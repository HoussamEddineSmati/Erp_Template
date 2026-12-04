import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertErrorEnvelope, assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

describe.skipIf(!shouldRunLiveApi())(
  'Tier 2 (F10): modules/core/sequences Concurrency & Boundary Validation — Rejection Cases',
  () => {
    it('concurrent N=10 Promise.all sequence allocations yield 10 unique gapless numbers (FOR UPDATE safety)', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const docType = runTag('CONC').replace(/[^A-Z0-9_]/gi, '_').slice(0, 20);
      assertStatus(
        await client.post('/sequences', {
          companyId: client.getContext().companyId,
          branchId: client.getContext().branchId,
          docType,
          prefix: 'CNC',
          fiscalYear: 2026,
          padding: 5,
        }),
        [200, 201],
        'Configure concurrent sequence',
      );

      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          client.post('/sequences/next', { docType, date: '2026-11-29' }),
        ),
      );

      for (const r of results) {
        assertStatus(r, [200, 201], 'Concurrent sequence call');
      }

      const seqNumbers = results
        .map((r) => unwrapData<{ seqNumber: number }>(r).seqNumber)
        .sort((a, b) => a - b);
      expect(seqNumbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    });

    it('rejects sequence allocation for unconfigured/unknown docType with 404 or 400', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const res = await client.post('/sequences/next', {
        docType: 'UNKNOWN_DOC_TYPE_XYZ',
        date: '2026-11-29',
      });
      assertErrorEnvelope(res, [400, 404], 'Unconfigured sequence docType');
    });

    it('does not advance sequence counter when allocation request fails validation', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const docType = runTag('ROLL').replace(/[^A-Z0-9_]/gi, '_').slice(0, 20);
      await client.post('/sequences', {
        companyId: client.getContext().companyId,
        branchId: client.getContext().branchId,
        docType,
        prefix: 'ROL',
        fiscalYear: 2026,
        padding: 5,
      });

      const first = unwrapData<{ seqNumber: number }>(
        await client.post('/sequences/next', { docType, date: '2026-11-29' }),
      );
      expect(first.seqNumber).toBe(1);

      const invalidDateRes = await client.post('/sequences/next', {
        docType,
        date: 'not-a-valid-date',
      });
      assertErrorEnvelope(invalidDateRes, [400, 422], 'Invalid date should not advance sequence');

      const second = unwrapData<{ seqNumber: number }>(
        await client.post('/sequences/next', { docType, date: '2026-11-29' }),
      );
      expect(second.seqNumber).toBe(2);
    });

    it('enforces cross-company sequence isolation', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const docType = runTag('TEN').replace(/[^A-Z0-9_]/gi, '_').slice(0, 20);
      await client.post('/sequences', {
        companyId: client.getContext().companyId,
        branchId: client.getContext().branchId,
        docType,
        prefix: 'TEN',
        fiscalYear: 2026,
        padding: 5,
      });

      client.setScope({ companyId: crypto.randomUUID() });
      const res = await client.post('/sequences/next', { docType, date: '2026-11-29' });
      assertErrorEnvelope(res, [400, 403, 404], 'Cross-company sequence isolation');
    });

    it('rejects invalid padding (<= 0) and duplicate sequence definitions', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const badPad = await client.post('/sequences', {
        companyId: client.getContext().companyId,
        branchId: client.getContext().branchId,
        docType: runTag('BPAD').slice(0, 20),
        prefix: 'BAD',
        fiscalYear: 2026,
        padding: 0,
      });
      assertErrorEnvelope(badPad, [400, 422], 'Zero padding rejected');

      const dupDocType = runTag('DUPSEQ').replace(/[^A-Z0-9_]/gi, '_').slice(0, 20);
      await client.post('/sequences', {
        companyId: client.getContext().companyId,
        branchId: client.getContext().branchId,
        docType: dupDocType,
        prefix: 'DUP',
        fiscalYear: 2026,
        padding: 5,
      });
      const dupRes = await client.post('/sequences', {
        companyId: client.getContext().companyId,
        branchId: client.getContext().branchId,
        docType: dupDocType,
        prefix: 'DUP',
        fiscalYear: 2026,
        padding: 5,
      });
      assertErrorEnvelope(dupRes, [400, 409], 'Duplicate sequence definition rejected');
    });
  },
);
