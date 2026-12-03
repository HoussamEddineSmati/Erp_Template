import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertErrorEnvelope } from '../helpers/api-client.js';
import { ERP_API_URL, shouldRunLiveApi } from '../helpers/env.js';

describe.skipIf(!shouldRunLiveApi())(
  'Tier 2 (F7): apps/api Bootstrap, Error Envelope & Guard Rejection — Boundary & Rejection Cases',
  () => {
    it('rejects invalid DTO payload on login with HTTP 400 structured error', async () => {
      const client = new ErpApiClient();
      const res = await client.post('/auth/login', { email: 'not-an-email', password: '' });
      assertErrorEnvelope(res, [400, 422], 'Invalid DTO validation');
    });

    it('rejects malformed JSON syntax with HTTP 400 (never 500 stack trace)', async () => {
      const client = new ErpApiClient();
      const prefix = await client.probePrefix();
      const res = await fetch(`${ERP_API_URL}${prefix}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json',
        signal: AbortSignal.timeout(5000),
      });
      const text = await res.text();
      expect([400, 422]).toContain(res.status);
      expect(text).not.toMatch(/\bat\s+[A-Za-z0-9_$.]+\s+\(.*:\d+:\d+\)/);
    });

    it('returns HTTP 404 structured JSON envelope for unknown routes', async () => {
      const client = new ErpApiClient();
      const res = await client.get('/__nonexistent_e2e_route__');
      assertErrorEnvelope(res, [404], 'Unknown API route');
    });

    it('strips internal stack traces and raw SQL queries from error responses', async () => {
      const client = new ErpApiClient();
      const res = await client.post('/auth/login', { email: 12345, password: null });
      assertErrorEnvelope(res, [400, 401, 422], 'Stack/SQL leak check');
    });

    it('rejects unauthenticated access to protected endpoints with HTTP 401', async () => {
      const client = new ErpApiClient();
      const res = await client.get('/org/companies');
      assertErrorEnvelope(res, [401], 'Unauthenticated protected route');
    });
  },
);
