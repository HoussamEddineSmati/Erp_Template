import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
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
            statusCode = HttpStatus.BAD_REQUEST;
            message = 'Referenced record does not exist or is still in use';
            error = 'Bad Request';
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

    response.status(statusCode).json(payload);
  }
}
