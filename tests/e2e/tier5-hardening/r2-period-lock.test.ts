import { describe, expect, it } from 'vitest';
import { assertErrorEnvelope, assertStatus, unwrapData } from '../helpers/api-client.js';
import { DATABASE_URL, loadPgModule, shouldRunLiveApi, shouldRunLiveDb } from '../helpers/env.js';
import { runTag } from '../helpers/fixtures.js';
import { accountIdByCode, ledgerQuery } from '../helpers/ledger-invariants.js';
import { createIsolatedFiscalYear, loginAdminFixture } from './_r2-ledger-fixtures.js';

/**
 * Tier 5 / R2 (BE-3) M6: closing a fiscal period cannot slip in between a posting's period gate and its
 * ledger insert. The poster pins the period row FOR SHARE; the close takes FOR UPDATE and therefore
 * waits for the in-flight posting. Reproduced deterministically by holding the JE counter lock so the
 * poster stalls AFTER passing the gate.
 */
describe.skipIf(!shouldRunLiveApi() || !shouldRunLiveDb())('Tier 5 R2: period close vs in-flight posting', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('a CLOSE issued while a posting is in flight waits for it; the posting then commits and later postings are refused', async () => {
    const f = await loginAdminFixture();
    const fy = await createIsolatedFiscalYear(f, runTag('LOCK'));
    const feb = fy.periods.find((p) => p.startDate.startsWith(`${fy.year}-02`));
    if (!feb) throw new Error('February period missing');
    const date = `${fy.year}-02-10`;
    const expense = await accountIdByCode(f.ctx.companyId, '5210');
    const cash = await accountIdByCode(f.ctx.companyId, '1111');
    const journalBody = {
      postingDate: date,
      memo: 'in-flight when the period is closed',
      lines: [
        { accountId: expense, debit: '11.0000', credit: '0.0000' },
        { accountId: cash, debit: '0.0000', credit: '11.0000' },
      ],
    };

    // Session B: hold the JE counter row lock so the poster stalls after the period gate.
    const { Client } = await loadPgModule();
    const holder = new Client({ connectionString: DATABASE_URL });
    await holder.connect();
    let poster: Promise<{ status: number; rawText: string; data: unknown }> | undefined;
    let closer: Promise<{ status: number; rawText: string; data: unknown }> | undefined;
    try {
      await holder.query('BEGIN');
      await holder.query(
        `SELECT id FROM document_sequences
          WHERE company_id = $1 AND branch_id = $2 AND doc_type = 'JE' AND fiscal_year = $3 FOR UPDATE`,
        [f.ctx.companyId, f.ctx.branchRydId, fy.year],
      );

      poster = f.client.post('/accounting/journals', journalBody);
      await sleep(1200); // poster passed the gate (FOR SHARE on Feb) and is now blocked on the counter

      closer = f.client.request('PATCH', `/org/fiscal-periods/${feb.id}/status`, { status: 'CLOSED' });
      await sleep(1500);

      // The close must still be waiting (it needs FOR UPDATE on a row the poster has FOR SHARE locked).
      const raced = await Promise.race([closer.then(() => 'closed-early'), sleep(300).then(() => 'waiting')]);
      expect(raced).toBe('waiting');
      const mid = await ledgerQuery<{ status: string }>('SELECT status FROM fiscal_periods WHERE id = $1', [feb.id]);
      expect(mid[0]?.status).toBe('OPEN');
    } finally {
      await holder.query('COMMIT').catch(() => undefined); // release the counter lock
      await holder.end().catch(() => undefined);
    }

    const postRes = await poster!;
    const closeRes = await closer!;
    assertStatus(postRes as never, [200, 201], 'In-flight posting commits');
    assertStatus(closeRes as never, [200, 201], 'Close completes after the posting');
    const journal = unwrapData<{ id: string }>(postRes as never);
    const inPeriod = await ledgerQuery<{ status: string }>(
      `SELECT fp.status FROM journal_entries je JOIN fiscal_periods fp ON fp.id = je.fiscal_period_id WHERE je.id = $1`,
      [journal.id],
    );
    expect(inPeriod[0]?.status).toBe('CLOSED');

    // a posting that starts after the close commits sees the new status and is refused
    assertErrorEnvelope(await f.client.post('/accounting/journals', journalBody), [422], 'Post after close');

    // reopen and clean up
    assertStatus(
      await f.client.request('PATCH', `/org/fiscal-periods/${feb.id}/status`, { status: 'OPEN' }),
      [200, 201],
      'Reopen',
    );
  });
});
