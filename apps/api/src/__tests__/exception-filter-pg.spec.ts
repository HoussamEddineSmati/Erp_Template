import { type ArgumentsHost, HttpStatus, Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AllExceptionsFilter } from '../common/filters/all-exceptions.filter';

function run(exception: unknown) {
  let status = 0;
  let body: Record<string, unknown> = {};
  const response = {
    status: vi.fn((c: number) => {
      status = c;
      return response;
    }),
    json: vi.fn((b: Record<string, unknown>) => {
      body = b;
      return response;
    }),
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ url: '/api/v1/x', method: 'POST', headers: { 'x-correlation-id': 'cid-1' } }),
    }),
  } as unknown as ArgumentsHost;
  new AllExceptionsFilter().catch(exception, host);
  return { status, body };
}

describe('AllExceptionsFilter PostgreSQL mappings', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['40001', '40P01'])('maps %s (serialization failure / deadlock) to a retryable 409', (code) => {
    const { status, body } = run({ code });
    expect(status).toBe(HttpStatus.CONFLICT);
    expect(body.retryable).toBe(true);
    expect(String(body.message)).toMatch(/retry/i);
  });

  it('maps 23000 (append-only ledger triggers) to a 409 "ledger is append-only", not a 500', () => {
    const { status, body } = run({ cause: { code: '23000' } });
    expect(status).toBe(HttpStatus.CONFLICT);
    expect(String(body.message)).toMatch(/ledger is append-only/i);
    expect(body.retryable).toBeUndefined();
  });

  it.each(['57014', '55P03'])('maps %s (statement timeout / lock not available) to a retryable 503', (code) => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { status, body } = run({ code });
    expect(status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(body.retryable).toBe(true);
    expect(String(body.message)).toMatch(/retry/i);
  });

  it('maps 22003 numeric overflow to 422 "amount out of range"', () => {
    const { status, body } = run({ cause: { code: '22003' } });
    expect(status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
    expect(body.message).toBe('amount out of range');
  });

  it('maps 23505 to 409 and 23503 by direction (missing parent 400, still referenced 409)', () => {
    expect(run({ code: '23505' }).status).toBe(HttpStatus.CONFLICT);
    expect(run({ code: '23503', detail: 'Key (id)=(1) is not present in table "x".' }).status).toBe(
      HttpStatus.BAD_REQUEST,
    );
    expect(run({ code: '23503', detail: 'Key (id)=(1) is still referenced from table "y".' }).status).toBe(
      HttpStatus.CONFLICT,
    );
  });

  it('logs 5xx with Logger.error but not 4xx, and never leaks internals to the client', () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { status, body } = run(new Error('boom: SELECT secret'));
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain('SELECT secret');
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(String(errorSpy.mock.calls[0]?.[0])).toContain('cid-1');

    errorSpy.mockClear();
    run({ code: '23505' });
    run({ code: '22003' });
    expect(errorSpy).not.toHaveBeenCalled();

    // unmapped PG error is a 5xx and must be logged too
    run({ code: '58000' });
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});
