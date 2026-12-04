import { describe, expect, it } from 'vitest';
import {
  ErpApiClient,
  assertErrorEnvelope,
  assertStatus,
  unwrapData,
} from '../helpers/api-client.js';
import {
  REQUIRE_M1,
  isWorkspaceReady,
  loadSharedModule,
  shouldRunLiveApi,
  shouldRunLiveDb,
} from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';
import { resolveAccountByCode, withPgClient } from './_scenario-helpers.js';

interface LifecycleModule {
  resolveActionTargetStatus: (from: string, action: string) => string;
  assertValidTransition: (from: string, to: string) => void;
}

interface MoneyModule {
  assertBalanced: (
    lines: ReadonlyArray<{ baseDebit: string | number; baseCredit: string | number }>,
  ) => { totalDebit: string; totalCredit: string; isBalanced: boolean };
}

describe('Tier 4 Scenario S04: Period-End Trial Balance, General Ledger & Contra-Reversal Audit Reconciliation', () => {
  describe.skipIf(!isWorkspaceReady() && !REQUIRE_M1)(
    'Deterministic S04 Contra-Reversal Lifecycle & Net-Zero Balance Contract',
    () => {
      it('enforces POSTED -> REVERSED one-way transition and confirms original + contra lines net to 0.0000', async () => {
        const lifecycle = await loadSharedModule<LifecycleModule>('document-lifecycle');
        const money = await loadSharedModule<MoneyModule>('money');

        expect(lifecycle.resolveActionTargetStatus('POSTED', 'REVERSE')).toBe('REVERSED');
        expect(() => lifecycle.assertValidTransition('REVERSED', 'POSTED')).toThrow();
        expect(() => lifecycle.assertValidTransition('REVERSED', 'REVERSED')).toThrow();

        const combined = money.assertBalanced([
          { baseDebit: '1250.0000', baseCredit: '0.0000' },
          { baseDebit: '0.0000', baseCredit: '1250.0000' },
          { baseDebit: '0.0000', baseCredit: '1250.0000' },
          { baseDebit: '1250.0000', baseCredit: '0.0000' },
        ]);
        expect(combined.isBalanced).toBe(true);
        expect(combined.totalDebit).toBe('2500.0000');
        expect(combined.totalCredit).toBe('2500.0000');
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi() || !shouldRunLiveDb())(
    'Live S04 Append-Only Ledger Contra-Reversal & Trial Balance Verification',
    () => {
      it('posts a journal, reverses via contra-entry, verifies zero mutation of original PostgreSQL rows, blocks double-reversal, and reconciles Trial Balance', async () => {
        const client = new ErpApiClient();
        assertStatus(
          await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
          [200, 201],
          'Admin login',
        );
        const tag = runTag('S04');

        const expAcc = await resolveAccountByCode(client, '5210');
        const bankAcc = await resolveAccountByCode(client, '1112');

        const jeRes = await client.post('/accounting/journals', {
          postingDate: '2026-05-15',
          memo: `Reversal test ${tag}`,
          lines: [
            { accountId: expAcc.id, currencyCode: 'SAR', exchangeRate: '1.000000', debit: '1250.0000', credit: '0.0000' },
            { accountId: bankAcc.id, currencyCode: 'SAR', exchangeRate: '1.000000', debit: '0.0000', credit: '1250.0000' },
          ],
        });
        assertStatus(jeRes, [200, 201], 'Post original journal entry');
        const orig = unwrapData<{ id: string }>(jeRes);

        const origSnapshot = await withPgClient(async (pg) => {
          const lines = await pg.query<{
            line_no: number;
            base_debit: string;
            base_credit: string;
          }>(
            `SELECT line_no, base_debit::text, base_credit::text FROM journal_entry_lines WHERE journal_entry_id = $1 ORDER BY line_no`,
            [orig.id],
          );
          return lines.rows;
        });
        expect(origSnapshot.length).toBe(2);

        const revRes = await client.post(`/accounting/journals/${orig.id}/reverse`, {
          reason: `Audit reversal ${tag}`,
        });
        assertStatus(revRes, [200, 201], 'Reverse journal entry');
        const revBody = unwrapData<{ id?: string; contraEntryId?: string }>(revRes);
        const contraId = revBody.contraEntryId ?? revBody.id;

        await withPgClient(async (pg) => {
          const jeRows = await pg.query<{
            id: string;
            status: string;
            reversed_by_entry_id: string | null;
            reversal_of_entry_id: string | null;
            total_debit: string;
            total_credit: string;
          }>(
            `SELECT id, status, reversed_by_entry_id, reversal_of_entry_id, total_debit::text, total_credit::text
             FROM journal_entries WHERE id = $1 OR reversal_of_entry_id = $1`,
            [orig.id],
          );
          const origDb = jeRows.rows.find((r) => r.id === orig.id);
          const contraDb = jeRows.rows.find((r) => r.reversal_of_entry_id === orig.id);
          expect(origDb?.status).toBe('REVERSED');
          expect(contraDb).toBeDefined();
          expect(contraDb?.status).toBe('POSTED');
          if (contraId && contraDb?.id !== orig.id) {
            expect(origDb?.reversed_by_entry_id).toBe(contraDb?.id);
          }

          const origLinesAfter = await pg.query<{
            line_no: number;
            base_debit: string;
            base_credit: string;
          }>(
            `SELECT line_no, base_debit::text, base_credit::text FROM journal_entry_lines WHERE journal_entry_id = $1 ORDER BY line_no`,
            [orig.id],
          );
          expect(origLinesAfter.rows).toEqual(origSnapshot);
        });

        const doubleRev = await client.post(`/accounting/journals/${orig.id}/reverse`, {
          reason: 'Duplicate reversal must fail',
        });
        assertErrorEnvelope(doubleRev, [400, 409, 422], 'Block second reversal');

        const tbRes = await client.get('/accounting/reports/trial-balance?from=2026-05-01&to=2026-05-31');
        assertStatus(tbRes, 200, 'Trial balance for 2026-05');
        const tb = unwrapData<{
          totalDebit?: string;
          totalCredit?: string;
          rows?: Array<Record<string, unknown>>;
          accounts?: Array<Record<string, unknown>>;
        }>(tbRes);
        expect(tb.totalDebit).toBeDefined();
        expect(tb.totalCredit).toBeDefined();
        expect(tb.totalDebit).toBe(tb.totalCredit);
        const tbRows = tb.rows ?? tb.accounts ?? [];
        expect(tbRows.length).toBeGreaterThan(0);

        const auditRes = await client.get(`/audit?entityId=${encodeURIComponent(orig.id)}`);
        assertStatus(auditRes, 200, 'Audit trail for reversed journal');
        expect(auditRes.rawText).toMatch(/REVERSE/i);
      });
    },
  );
});
