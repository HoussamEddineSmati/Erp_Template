import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { getRequestContext } from '../context/request-context';

interface PgErrorLike {
  code?: string;
  detail?: string;
  constraint?: string;
}

function extractPgError(exception: unknown): PgErrorLike | null {
  if (!exception || typeof exception !== 'object') {
    return null;
  }
  const direct = exception as PgErrorLike & { cause?: unknown };
  if (typeof direct.code === 'string' && /^[0-9A-Z]{5}$/.test(direct.code)) {
    return direct;
  }
  if (direct.cause && typeof direct.cause === 'object') {
    const nested = direct.cause as PgErrorLike;
    if (typeof nested.code === 'string' && /^[0-9A-Z]{5}$/.test(nested.code)) {
      return nested;
    }
  }
  return null;
}

function isJsonSyntaxError(exception: unknown): boolean {
  if (!exception || typeof exception !== 'object') {
    return false;
  }
  const rec = exception as { type?: unknown; body?: unknown; status?: unknown };
  if (rec.type === 'entity.parse.failed') {
    return true;
  }
  if (exception instanceof SyntaxError && 'body' in rec) {
    return true;
  }
  return false;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request & { erpContext?: { correlationId?: string } }>();

    const correlationId =
      request?.erpContext?.correlationId ??
      getRequestContext()?.correlationId ??
      (typeof request?.headers?.['x-correlation-id'] === 'string'
        ? request.headers['x-correlation-id']
        : undefined);

    let statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: string | string[] = 'Internal server error';
    let error = 'Internal Server Error';
    let errors: unknown;
    let retryable = false;

    if (isJsonSyntaxError(exception)) {
      statusCode = HttpStatus.BAD_REQUEST;
      message = 'Malformed JSON request payload';
      error = 'Bad Request';
    } else if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        message = body;
        error = exception.name;
      } else if (body && typeof body === 'object') {
        const rec = body as Record<string, unknown>;
        if (typeof rec.message === 'string' || Array.isArray(rec.message)) {
          message = rec.message as string | string[];
        } else {
          message = exception.message;
        }
        if (typeof rec.error === 'string') {
          error = rec.error;
        } else {
          error = exception.name;
        }
        if (rec.errors !== undefined) {
          errors = rec.errors;
        }
      }
    } else {
      const pgErr = extractPgError(exception);
      if (pgErr) {
        switch (pgErr.code) {
          case '23505':
            statusCode = HttpStatus.CONFLICT;
            message = 'Duplicate record violates unique constraint';
            error = 'Conflict';
            break;
          case '23503':
            if (/still referenced/i.test(pgErr.detail ?? '')) {
              // DELETE/UPDATE of a row that other records still point to.
              statusCode = HttpStatus.CONFLICT;
              message = 'Record is still referenced by other records';
              error = 'Conflict';
            } else {
              statusCode = HttpStatus.BAD_REQUEST;
              message = 'Referenced record does not exist or is still in use';
              error = 'Bad Request';
            }
            break;
          case '40001': // serialization_failure
          case '40P01': // deadlock_detected
            statusCode = HttpStatus.CONFLICT;
            message = 'Concurrent update conflict; please retry the request';
            error = 'Conflict';
            retryable = true;
            break;
          case '23000': // integrity_constraint_violation: raised by the harden.sql append-only triggers
            statusCode = HttpStatus.CONFLICT;
            message = 'Operation rejected: the ledger is append-only (post a reversal instead)';
            error = 'Conflict';
            break;
          case '57014': // query_canceled (statement_timeout)
          case '55P03': // lock_not_available (lock_timeout / NOWAIT)
            statusCode = HttpStatus.SERVICE_UNAVAILABLE;
            message =
              pgErr.code === '57014'
                ? 'The database operation timed out; please retry the request'
                : 'The record is locked by another operation; please retry the request';
            error = 'Service Unavailable';
            retryable = true;
            break;
          case '22003': // numeric_value_out_of_range
            statusCode = HttpStatus.UNPROCESSABLE_ENTITY;
            message = 'amount out of range';
            error = 'Unprocessable Entity';
            break;
          case '23514':
            statusCode = HttpStatus.UNPROCESSABLE_ENTITY;
            message = 'Record violates database check constraint';
            error = 'Unprocessable Entity';
            break;
          case '22P02':
            statusCode = HttpStatus.BAD_REQUEST;
            message = 'Invalid identifier or value syntax';
            error = 'Bad Request';
            break;
          default:
            statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
            message = 'Database operation failed';
            error = 'Internal Server Error';
            break;
        }
      }
    }

    if (statusCode >= HttpStatus.INTERNAL_SERVER_ERROR) {
      // Never leak internals to the client, but make sure operators can see what happened.
      // Prefer the driver-level cause: Drizzle's wrapper message embeds the SQL text and bound
      // parameters (which can include password hashes), the underlying pg error does not.
      const cause = (exception as { cause?: unknown } | null)?.cause;
      const root = cause instanceof Error ? cause : exception;
      const detail =
        root instanceof Error ? (root.stack ?? root.message) : String(root);
      this.logger.error(
        `${request?.method ?? ''} ${request?.url ?? ''} -> ${statusCode}` +
          (correlationId ? ` [correlationId=${correlationId}]` : ''),
        detail,
      );
    }

    const payload: Record<string, unknown> = {
      statusCode,
      message,
      error,
      timestamp: new Date().toISOString(),
      path: request?.url ?? '',
    };

    if (correlationId) {
      payload.correlationId = correlationId;
    }
    if (errors !== undefined) {
      payload.errors = errors;
    }
    if (retryable) {
      payload.retryable = true;
    }

    response.status(statusCode).json(payload);
  }
}
