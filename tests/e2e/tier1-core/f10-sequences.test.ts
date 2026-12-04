import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

describe.skipIf(!shouldRunLiveApi())(
  'Tier 1 (F10): modules/core/sequences Gapless Fiscal Numbering — Happy Path',
  () => {
    it('configures a document sequence rule for (companyId, branchId, docType, fiscalYear)', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const docType = runTag('DOC').replace(/[^A-Z0-9_]/gi, '_').slice(0, 20);
      const res = await client.post('/sequences', {
        companyId: client.getContext().companyId,
        branchId: client.getContext().branchId,
        docType,
        prefix: 'INV',
        fiscalYear: 2026,
        padding: 5,
      });
      assertStatus(res, [200, 201], 'POST /sequences');
    });

    it('allocates first sequence number matching {PREFIX}-{BRANCH}-{YYYY}-00001', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const docType = runTag('SEQ1').replace(/[^A-Z0-9_]/gi, '_').slice(0, 20);
      await client.post('/sequences', {
        companyId: client.getContext().companyId,
        branchId: client.getContext().branchId,
        docType,
        prefix: 'SINV',
        fiscalYear: 2026,
        padding: 5,
      });

      const nextRes = await client.post<{ formattedNumber: string; seqNumber: number }>(
        '/sequences/next',
        { docType, date: '2026-11-29' },
      );
      assertStatus(nextRes, [200, 201], 'POST /sequences/next');
      const data = unwrapData<{ formattedNumber: string; seqNumber: number }>(nextRes);
      expect(data.seqNumber).toBe(1);
      expect(data.formattedNumber).toMatch(/^SINV-[A-Z0-9_-]+-2026-00001$/);
    });

    it('increments subsequent sequence numbers strictly gaplessly (00001, 00002, 00003)', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const docType = runTag('SEQG').replace(/[^A-Z0-9_]/gi, '_').slice(0, 20);
      await client.post('/sequences', {
        companyId: client.getContext().companyId,
        branchId: client.getContext().branchId,
        docType,
        prefix: 'PO',
        fiscalYear: 2026,
        padding: 5,
      });

      const seqs: number[] = [];
      for (let i = 0; i < 3; i++) {
        const res = await client.post('/sequences/next', { docType, date: '2026-11-29' });
        assertStatus(res, [200, 201], `Sequence allocation #${i + 1}`);
        const d = unwrapData<{ seqNumber: number }>(res);
        seqs.push(d.seqNumber);
      }
      expect(seqs).toEqual([1, 2, 3]);
    });

    it('isolates counters independently across branches for the same docType', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const branchRes = await client.post('/org/branches', {
        companyId: client.getContext().companyId,
        code: runTag('B2').slice(0, 10),
        nameEn: 'Branch Two',
        nameAr: 'الفرع الثاني',
      });
      assertStatus(branchRes, [200, 201], 'Create branch 2');
      const branch2 = unwrapData<{ id: string }>(branchRes);

      const docType = runTag('BRISO').replace(/[^A-Z0-9_]/gi, '_').slice(0, 20);
      await client.post('/sequences', {
        companyId: client.getContext().companyId,
        branchId: client.getContext().branchId,
        docType,
        prefix: 'JV',
        fiscalYear: 2026,
        padding: 5,
      });
      await client.post('/sequences', {
        companyId: client.getContext().companyId,
        branchId: branch2.id,
        docType,
        prefix: 'JV',
        fiscalYear: 2026,
        padding: 5,
      });

      const b1Next = unwrapData<{ seqNumber: number }>(
        await client.post('/sequences/next', { docType, date: '2026-11-29' }),
      );
      client.setScope({ branchId: branch2.id });
      const b2Next = unwrapData<{ seqNumber: number }>(
        await client.post('/sequences/next', { docType, date: '2026-11-29' }),
      );

      expect(b1Next.seqNumber).toBe(1);
      expect(b2Next.seqNumber).toBe(1);
    });

    it('isolates counters across distinct fiscal years for the same branch and docType', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const docType = runTag('FYISO').replace(/[^A-Z0-9_]/gi, '_').slice(0, 20);
      await client.post('/sequences', {
        companyId: client.getContext().companyId,
        branchId: client.getContext().branchId,
        docType,
        prefix: 'PAY',
        fiscalYear: 2026,
        padding: 5,
      });
      await client.post('/sequences', {
        companyId: client.getContext().companyId,
        branchId: client.getContext().branchId,
        docType,
        prefix: 'PAY',
        fiscalYear: 2027,
        padding: 5,
      });

      const y26 = unwrapData<{ formattedNumber: string; seqNumber: number }>(
        await client.post('/sequences/next', { docType, date: '2026-11-29' }),
      );
      const y27 = unwrapData<{ formattedNumber: string; seqNumber: number }>(
        await client.post('/sequences/next', { docType, date: '2027-01-15' }),
      );

      expect(y26.seqNumber).toBe(1);
      expect(y26.formattedNumber).toContain('-2026-00001');
      expect(y27.seqNumber).toBe(1);
      expect(y27.formattedNumber).toContain('-2027-00001');
    });
  },
);
