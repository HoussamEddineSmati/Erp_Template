import { describe, expect, it } from 'vitest';
import {
  type ApiResponse,
  ErpApiClient,
  assertErrorEnvelope,
  assertStatus,
  unwrapData,
} from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

interface AccountRecord {
  id: string;
  code: string;
  isGroup: boolean;
}

interface FiscalPeriodRecord {
  id: string;
  code: string;
  status: string;
}

function extractList<T>(res: ApiResponse<unknown>): T[] {
  const payload = unwrapData<unknown>(res);
  if (Array.isArray(payload)) {
    return payload as T[];
  }
  if (payload && typeof payload === 'object') {
    const rec = payload as Record<string, unknown>;
    for (const key of ['items', 'rows', 'data', 'entries']) {
      if (Array.isArray(rec[key])) {
        return rec[key] as T[];
      }
    }
  }
  throw new Error(`Expected array payload, got: ${JSON.stringify(payload)}`);
}

async function loginAdmin(): Promise<ErpApiClient> {
  const client = new ErpApiClient();
  const res = await client.loginCached(
    SEEDED_ADMIN_CREDENTIALS.email,
    SEEDED_ADMIN_CREDENTIALS.password,
  );
  assertStatus(res, [200, 201], 'Admin login');
  return client;
}

describe.skipIf(!shouldRunLiveApi())(
  'Tier 2 (F18): modules/domains/accounting Ledger Integrity, Closed Period & Immutability — Boundary Cases',
  () => {
    it('rejects journal entry unbalanced by smallest monetary unit (0.0001 drift)', async () => {
      const client = await loginAdmin();
      const accounts = extractList<AccountRecord>(await client.get('/accounting/accounts'));
      const cashAcc = accounts.find((a) => a.code === '1111');
      const revAcc = accounts.find((a) => a.code === '4110');
      if (!cashAcc || !revAcc) {
        throw new Error('Seeded 1111/4110 missing');
      }

      const res = await client.post('/accounting/journals', {
        postingDate: '2026-11-16',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        memo: '0.0001 drift test',
        lines: [
          { accountId: cashAcc.id, debit: '100.0001', credit: '0.0000' },
          { accountId: revAcc.id, debit: '0.0000', credit: '100.0000' },
        ],
      });
      assertErrorEnvelope(res, [400, 422], 'Unbalanced 0.0001 drift rejected');
    });

    it('rejects posting to a CLOSED fiscal period and out-of-calendar posting date', async () => {
      const client = await loginAdmin();
      const accounts = extractList<AccountRecord>(await client.get('/accounting/accounts'));
      const cashAcc = accounts.find((a) => a.code === '1111');
      const expAcc = accounts.find((a) => a.code === '5210');
      if (!cashAcc || !expAcc) {
        throw new Error('Seeded 1111/5210 missing');
      }

      const outOfFyRes = await client.post('/accounting/journals', {
        postingDate: '2020-01-15',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        memo: 'Out of fiscal calendar',
        lines: [
          { accountId: expAcc.id, debit: '100.0000', credit: '0.0000' },
          { accountId: cashAcc.id, debit: '0.0000', credit: '100.0000' },
        ],
      });
      assertErrorEnvelope(outOfFyRes, [400, 409, 422], 'Out-of-FY posting rejected');

      const periods = extractList<FiscalPeriodRecord>(await client.get('/org/fiscal-periods'));
      const janPeriod = periods.find((p) => p.code === '2026-01');
      expect(janPeriod, 'Seeded fiscal period 2026-01 must exist').toBeDefined();
      if (!janPeriod) {
        throw new Error('Seeded fiscal period 2026-01 missing');
      }
      const wasOpen = janPeriod.status === 'OPEN';
      if (wasOpen) {
        await client.patch(`/org/fiscal-periods/${janPeriod.id}/status`, {
          status: 'CLOSED',
        });
      }
      try {
        const closedRes = await client.post('/accounting/journals', {
          postingDate: '2026-01-15',
          sourceModule: 'ACCOUNTING',
          sourceDocType: 'MANUAL_JOURNAL',
          memo: 'Closed period posting attempt',
          lines: [
            { accountId: expAcc.id, debit: '100.0000', credit: '0.0000' },
            { accountId: cashAcc.id, debit: '0.0000', credit: '100.0000' },
          ],
        });
        assertErrorEnvelope(closedRes, [400, 409, 422], 'Closed fiscal period rejected');
      } finally {
        if (wasOpen) {
          await client.patch(`/org/fiscal-periods/${janPeriod.id}/status`, {
            status: 'OPEN',
          });
        }
      }
    });

    it('rejects posting directly to a group/summary account (1100 Current Assets)', async () => {
      const client = await loginAdmin();
      const accounts = extractList<AccountRecord>(await client.get('/accounting/accounts'));
      const groupAcc = accounts.find((a) => a.code === '1100' && a.isGroup);
      const revAcc = accounts.find((a) => a.code === '4110');
      if (!groupAcc || !revAcc) {
        throw new Error('Seeded 1100 group or 4110 missing');
      }

      const res = await client.post('/accounting/journals', {
        postingDate: '2026-11-16',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        memo: 'Group account rejection test',
        lines: [
          { accountId: groupAcc.id, debit: '200.0000', credit: '0.0000' },
          { accountId: revAcc.id, debit: '0.0000', credit: '200.0000' },
        ],
      });
      assertErrorEnvelope(res, [400, 422], 'Group account posting rejected');
    });

    it('rejects posting to AR (1120) or AP (2110) control accounts without partnerId', async () => {
      const client = await loginAdmin();
      const accounts = extractList<AccountRecord>(await client.get('/accounting/accounts'));
      const arAcc = accounts.find((a) => a.code === '1120');
      const revAcc = accounts.find((a) => a.code === '4110');
      if (!arAcc || !revAcc) {
        throw new Error('Seeded 1120/4110 missing');
      }

      const res = await client.post('/accounting/journals', {
        postingDate: '2026-11-16',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        memo: 'Missing partner on AR control account',
        lines: [
          { accountId: arAcc.id, partnerId: null, debit: '300.0000', credit: '0.0000' },
          { accountId: revAcc.id, debit: '0.0000', credit: '300.0000' },
        ],
      });
      assertErrorEnvelope(res, [400, 422], 'Control account without partnerId rejected');
    });

    it('rejects single-line journal entries and lines with simultaneous positive debit and credit', async () => {
      const client = await loginAdmin();
      const accounts = extractList<AccountRecord>(await client.get('/accounting/accounts'));
      const cashAcc = accounts.find((a) => a.code === '1111');
      const expAcc = accounts.find((a) => a.code === '5210');
      if (!cashAcc || !expAcc) {
        throw new Error('Seeded 1111/5210 missing');
      }

      const singleLineRes = await client.post('/accounting/journals', {
        postingDate: '2026-11-16',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        lines: [{ accountId: cashAcc.id, debit: '100.0000', credit: '0.0000' }],
      });
      assertErrorEnvelope(singleLineRes, [400, 422], 'Single-line journal rejected');

      const dualSideRes = await client.post('/accounting/journals', {
        postingDate: '2026-11-16',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        lines: [
          { accountId: expAcc.id, debit: '50.0000', credit: '50.0000' },
          { accountId: cashAcc.id, debit: '0.0000', credit: '0.0000' },
        ],
      });
      assertErrorEnvelope(dualSideRes, [400, 422], 'Simultaneous debit and credit line rejected');
    });

    it('rejects double-reversal of an already REVERSED journal entry', async () => {
      const client = await loginAdmin();
      const accounts = extractList<AccountRecord>(await client.get('/accounting/accounts'));
      const expAcc = accounts.find((a) => a.code === '5210');
      const cashAcc = accounts.find((a) => a.code === '1111');
      if (!expAcc || !cashAcc) {
        throw new Error('Seeded 5210/1111 missing');
      }

      const postRes = await client.post('/accounting/journals', {
        postingDate: '2026-11-16',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        memo: `Double reverse JE ${runTag('DRJE')}`,
        lines: [
          { accountId: expAcc.id, debit: '125.0000', credit: '0.0000' },
          { accountId: cashAcc.id, debit: '0.0000', credit: '125.0000' },
        ],
      });
      assertStatus(postRes, [200, 201]);
      const je = unwrapData<{ id: string }>(postRes);

      assertStatus(
        await client.post(`/accounting/journals/${je.id}/reverse`, { reason: 'First reversal' }),
        [200, 201],
      );
      const secondRev = await client.post(`/accounting/journals/${je.id}/reverse`, {
        reason: 'Second reversal',
      });
      assertErrorEnvelope(secondRev, [400, 409, 422], 'Double reversal of journal rejected');
    });

    it('rejects zero/same-currency exchange rates and direct PATCH/DELETE on immutable POSTED journal', async () => {
      const client = await loginAdmin();
      const accounts = extractList<AccountRecord>(await client.get('/accounting/accounts'));
      const expAcc = accounts.find((a) => a.code === '5210');
      const cashAcc = accounts.find((a) => a.code === '1111');
      if (!expAcc || !cashAcc) {
        throw new Error('Seeded 5210/1111 missing');
      }

      const zeroFxRes = await client.post('/accounting/exchange-rates', {
        fromCurrency: 'USD',
        toCurrency: 'SAR',
        rate: '0.000000',
        effectiveDate: '2026-11-16',
      });
      assertErrorEnvelope(zeroFxRes, [400, 422], 'Zero exchange rate rejected');

      const sameFxRes = await client.post('/accounting/exchange-rates', {
        fromCurrency: 'SAR',
        toCurrency: 'SAR',
        rate: '1.000000',
        effectiveDate: '2026-11-16',
      });
      assertErrorEnvelope(sameFxRes, [400, 422], 'Same-currency exchange rate rejected');

      const postRes = await client.post('/accounting/journals', {
        postingDate: '2026-11-16',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        memo: `Immutable JE ${runTag('IMM')}`,
        lines: [
          { accountId: expAcc.id, debit: '75.0000', credit: '0.0000' },
          { accountId: cashAcc.id, debit: '0.0000', credit: '75.0000' },
        ],
      });
      assertStatus(postRes, [200, 201]);
      const je = unwrapData<{ id: string }>(postRes);

      const patchRes = await client.patch(`/accounting/journals/${je.id}`, {
        memo: 'Tampered memo',
      });
      assertErrorEnvelope(patchRes, [400, 403, 404, 405, 409], 'PATCH posted journal rejected');

      const delRes = await client.delete(`/accounting/journals/${je.id}`);
      assertErrorEnvelope(delRes, [400, 403, 404, 405, 409], 'DELETE posted journal rejected');
    });
  },
);
