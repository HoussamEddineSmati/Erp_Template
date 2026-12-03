import {
  type ArgumentsHost,
  BadRequestException,
  ConflictException,
  HttpStatus,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AppModule } from '../app.module';
import { DRIZZLE_DB, PG_POOL } from '../common/db/drizzle.tokens';
import { AllExceptionsFilter } from '../common/filters/all-exceptions.filter';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { AttachmentsService } from '../modules/core/attachments/attachments.service';
import { LocalFsStorageProvider } from '../modules/core/attachments/local-fs-storage.provider';
import { IamService } from '../modules/core/iam/iam.service';
import { OrgService } from '../modules/core/org/org.service';
import { PrintingService } from '../modules/core/printing/printing.service';
import { SequenceService } from '../modules/core/sequences/sequences.service';
import { WorkflowService } from '../modules/core/workflow/workflow.service';

function createHttpHost(url = '/api/v1/test') {
  let capturedStatus = 0;
  let capturedBody: Record<string, unknown> = {};

  const response = {
    status: vi.fn((code: number) => {
      capturedStatus = code;
      return response;
    }),
    json: vi.fn((body: Record<string, unknown>) => {
      capturedBody = body;
      return response;
    }),
  };

  const request = {
    url,
    headers: { 'x-correlation-id': 'corr-123' },
  };

  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => request,
    }),
  } as unknown as ArgumentsHost;

  return {
    host,
    getStatus: () => capturedStatus,
    getBody: () => capturedBody,
  };
}

describe('Bootstrap & Common (F7)', () => {
  it('ZodValidationPipe parses valid payloads and throws structured 400 errors on invalid payloads', () => {
    const schema = z.object({
      email: z.string().email(),
      count: z.number().int().positive(),
    });
    const pipe = new ZodValidationPipe(schema);

    expect(pipe.transform({ email: 'a@b.com', count: 2 }, { type: 'body' })).toEqual({
      email: 'a@b.com',
      count: 2,
    });

    try {
      pipe.transform({ email: 'bad', count: -1 }, { type: 'body' });
      expect.unreachable('Expected BadRequestException');
    } catch (err) {
      expect(err).toBeInstanceOf(BadRequestException);
      const body = (err as BadRequestException).getResponse() as Record<string, unknown>;
      expect(body.statusCode).toBe(400);
      expect(Array.isArray(body.errors)).toBe(true);
    }
  });

  it('AllExceptionsFilter maps JSON syntax errors, HttpExceptions, and PG codes without leaking stack or SQL', () => {
    const filter = new AllExceptionsFilter();

    const hSyntax = createHttpHost();
    const syntaxErr = Object.assign(new SyntaxError('Unexpected token } in JSON'), {
      type: 'entity.parse.failed',
      body: '{bad}',
      status: 400,
    });
    filter.catch(syntaxErr, hSyntax.host);
    expect(hSyntax.getStatus()).toBe(HttpStatus.BAD_REQUEST);
    expect(hSyntax.getBody().message).toBe('Malformed JSON request payload');
    expect(hSyntax.getBody().stack).toBeUndefined();

    const hInternalSyntax = createHttpHost();
    filter.catch(
      new SyntaxError('Invalid regular expression: /[/: Unterminated character class'),
      hInternalSyntax.host,
    );
    expect(hInternalSyntax.getStatus()).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(hInternalSyntax.getBody().message).toBe('Internal server error');
    expect(hInternalSyntax.getBody().stack).toBeUndefined();

    const hConflict = createHttpHost();
    filter.catch(new ConflictException('Duplicate code'), hConflict.host);
    expect(hConflict.getStatus()).toBe(HttpStatus.CONFLICT);
    expect(hConflict.getBody().message).toBe('Duplicate code');
    expect(hConflict.getBody().stack).toBeUndefined();

    const hUnique = createHttpHost();
    filter.catch(
      {
        code: '23505',
        detail: 'Key (code)=(RYD) already exists',
        query: 'SELECT * FROM branches',
        stack: 'Error: at db.ts:1:1',
      },
      hUnique.host,
    );
    expect(hUnique.getStatus()).toBe(HttpStatus.CONFLICT);
    expect(JSON.stringify(hUnique.getBody())).not.toContain('SELECT * FROM');
    expect(hUnique.getBody().stack).toBeUndefined();

    const hFk = createHttpHost();
    filter.catch({ cause: { code: '23503' } }, hFk.host);
    expect(hFk.getStatus()).toBe(HttpStatus.BAD_REQUEST);

    const hCheck = createHttpHost();
    filter.catch({ code: '23514' }, hCheck.host);
    expect(hCheck.getStatus()).toBe(HttpStatus.UNPROCESSABLE_ENTITY);

    const hUnknown = createHttpHost();
    filter.catch(new Error('SELECT secret FROM users'), hUnknown.host);
    expect(hUnknown.getStatus()).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(hUnknown.getBody().message).toBe('Internal server error');
    expect(JSON.stringify(hUnknown.getBody())).not.toContain('SELECT secret');
    expect(hUnknown.getBody().stack).toBeUndefined();
  });

  it('AppModule compiles and initializes all NestJS DI providers cleanly (including LocalFsStorageProvider)', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PG_POOL)
      .useValue({ end: vi.fn(async () => undefined) })
      .overrideProvider(DRIZZLE_DB)
      .useValue({})
      .compile();

    const app = moduleRef.createNestApplication();
    await app.init();

    expect(moduleRef.get(LocalFsStorageProvider)).toBeInstanceOf(
      LocalFsStorageProvider,
    );
    expect(moduleRef.get(AttachmentsService)).toBeInstanceOf(AttachmentsService);
    expect(moduleRef.get(IamService)).toBeInstanceOf(IamService);
    expect(moduleRef.get(OrgService)).toBeInstanceOf(OrgService);
    expect(moduleRef.get(SequenceService)).toBeInstanceOf(SequenceService);
    expect(moduleRef.get(WorkflowService)).toBeInstanceOf(WorkflowService);
    expect(moduleRef.get(PrintingService)).toBeInstanceOf(PrintingService);

    await app.close();
  });
});
