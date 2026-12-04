import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertErrorEnvelope, assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi, shouldRunLiveDb } from '../helpers/env.js';
import { runTag } from '../helpers/fixtures.js';
import {
  accountIdByCode,
  collectLedgerViolations,
  ledgerQuery,
  withLedgerDb,
} from '../helpers/ledger-invariants.js';
import { extractArray } from '../tier4-scenarios/_scenario-helpers.js';
import {
  type LedgerFixture,
  POSTING_DATE,
  adjustStock,
  createCustomerFixture,
  loginAdminFixture,
  newStockItem,
  postSalesDoc,
  stockBalance,
} from './_r2-ledger-fixtures.js';

/**
 * Tier 5 / R2 (BE-3): ledger ownership. Entries and stock vouchers created by a source document are
 * reversed through that document only (B2); manual journals cannot spoof provenance or touch control
 * accounts without `accounting:journal:post_control` (m1); reversal dates (m3); DB-level protection.
 */
describe.skipIf(!shouldRunLiveApi() || !shouldRunLiveDb())('Tier 5 R2: ledger ownership and protection', () => {
  async function restrictedJournalClient(f: LedgerFixture): Promise<ErpApiClient> {
    const wanted = [
      'accounting:journal:read',
      'accounting:journal:create',
      'accounting:journal:post',
      'accounting:journal:reverse',
      'accounting:coa:read',
    ];
    const perms = extractArray<{ id: string; code: string }>(await f.client.get('/iam/permissions'));
    const permissionIds = wanted.map((code) => {
      const row = perms.find((p) => p.code === code);
      if (!row) throw new Error(`Permission ${code} missing from catalog`);
      return row.id;
    });
    const tag = runTag('JRN');
    const roleRes = await f.client.post('/iam/roles', {
      code: `R2_${tag}`.slice(0, 60),
      nameEn: `R2 journal clerk ${tag}`,
      nameAr: `كاتب قيود ${tag}`,
      dataScope: 'COMPANY',
      permissionIds,
    });
    assertStatus(roleRes, [200, 201], 'Create restricted role');
    const roleId = unwrapData<{ id: string }>(roleRes).id;
    const email = `${tag.toLowerCase()}@alnoor.erp.local`;
    const userRes = await f.client.post('/iam/users', {
      email,
      password: 'Clerk@123456',
      fullNameEn: `Journal Clerk ${tag}`,
      fullNameAr: `كاتب ${tag}`,
      defaultBranchId: f.ctx.branchRydId,
      roleIds: [roleId],
    });
    assertStatus(userRes, [200, 201], 'Create restricted user');
    const clerk = new ErpApiClient();
    assertStatus(await clerk.login(email, 'Clerk@123456'), [200, 201], 'Clerk login');
    return clerk;
  }

  it('B2b: a sales-invoice journal cannot be reversed through the manual-journal endpoint (409); the document path still works', async () => {
    const f = await loginAdminFixture();
    const customerId = await createCustomerFixture(f, 'OWN');
    const item = await newStockItem(f, 'OWNINV');
    const inv = await postSalesDoc(f, {
      docType: 'INVOICE',
      partnerId: customerId,
      lines: [{ itemId: item, uomId: f.ctx.uomPcsId, qty: '1.000000', unitPrice: '100.0000', taxId: f.ctx.vat15Id }],
    });
    expect(inv.journalEntryId).toBeTruthy();

    const bypass = await f.client.post(`/accounting/journals/${inv.journalEntryId}/reverse`, { reason: 'bypass' });
    assertErrorEnvelope(bypass, [409], 'Reverse document journal via manual endpoint');
    expect(bypass.rawText).toMatch(/source document/i);

    const je = unwrapData<{ status: string }>(await f.client.get(`/accounting/journals/${inv.journalEntryId}`));
    expect(je.status).toBe('POSTED');
    const doc = unwrapData<{ status: string }>(await f.client.get(`/sales/documents/${inv.id}`));
    expect(doc.status).toBe('POSTED');

    // the owning document reverses its own journal consistently
    const ok = await f.client.post(`/sales/documents/${inv.id}/reverse`, { reason: 'proper path' });
    assertStatus(ok, [200, 201], 'Reverse via sales document');
    expect(
      await collectLedgerViolations({ journalEntryIds: [inv.journalEntryId!], documentIds: [inv.id] }),
    ).toEqual([]);
  });

  it('B2a: the generic inventory endpoint refuses vouchers owned by a delivery note (409) and leaves stock untouched', async () => {
    const f = await loginAdminFixture();
    const customerId = await createCustomerFixture(f, 'OWNDN');
    const item = await newStockItem(f, 'OWNDN', '20.0000');
    await adjustStock(f, item, '10.000000', '20.0000');

    const dn = await postSalesDoc(f, {
      docType: 'DELIVERY',
      partnerId: customerId,
      warehouseId: f.ctx.whRydId,
      lines: [{ itemId: item, uomId: f.ctx.uomPcsId, qty: '3.000000', unitPrice: '50.0000' }],
    });
    expect((await stockBalance(f, item)).qtyOnHand).toBe('7.000000');

    for (const voucherType of ['DN', 'SINV', 'GRN', 'BILL', 'SCN', 'BDN', 'JOB']) {
      const res = await f.client.post(`/inventory/vouchers/${voucherType}/${dn.id}/reverse`, { reason: 'bypass' });
      assertErrorEnvelope(res, [409], `Generic reverse of ${voucherType}`);
    }
    expect((await stockBalance(f, item)).qtyOnHand).toBe('7.000000');
    const docAfter = unwrapData<{ status: string }>(await f.client.get(`/sales/documents/${dn.id}`));
    expect(docAfter.status).toBe('POSTED');

    // reversing the delivery through its own document restores stock, journal and document together
    assertStatus(await f.client.post(`/sales/documents/${dn.id}/reverse`, {}), [200, 201], 'Reverse DN');
    expect((await stockBalance(f, item)).qtyOnHand).toBe('10.000000');
    expect(await collectLedgerViolations({ itemIds: [item], sourceDocIds: [dn.id] })).toEqual([]);
  });

  it('B2a: stand-alone STOCK_ADJUSTMENT / STOCK_TRANSFER vouchers stay reversible (aliases STKA / STKT accepted)', async () => {
    const f = await loginAdminFixture();
    const item = await newStockItem(f, 'OWNADJ');
    const adj = await adjustStock(f, item, '4.000000', '10.0000');
    const viaAlias = await f.client.post(`/inventory/vouchers/STKA/${adj.voucherId}/reverse`, { reason: 'alias' });
    assertStatus(viaAlias, [200, 201], 'Reverse via STKA alias');
    expect((await stockBalance(f, item)).qtyOnHand).toBe('0.000000');

    await adjustStock(f, item, '5.000000', '10.0000');
    const tr = await f.client.post('/inventory/transfers', {
      fromWarehouseId: f.ctx.whRydId,
      toWarehouseId: f.ctx.whJedId,
      postingDate: POSTING_DATE,
      lines: [{ itemId: item, uomId: f.ctx.uomPcsId, qty: '2.000000' }],
    });
    const voucher = unwrapData<{ voucherId: string; voucherType: string }>(tr);
    assertStatus(
      await f.client.post(`/inventory/vouchers/${voucher.voucherType}/${voucher.voucherId}/reverse`, {}),
      [200, 201],
      'Reverse transfer',
    );
    expect((await stockBalance(f, item, f.ctx.whJedId)).qtyOnHand).toBe('0.000000');
    expect((await stockBalance(f, item)).qtyOnHand).toBe('5.000000');
  });

  it('m1: manual journals ignore client provenance, are stamped ACCOUNTING/MANUAL_JOURNAL and reverse via the manual endpoint', async () => {
    const f = await loginAdminFixture();
    const cash = await accountIdByCode(f.ctx.companyId, '1111');
    const expense = await accountIdByCode(f.ctx.companyId, '5210');
    const customerId = await createCustomerFixture(f, 'SPOOF');
    const invoice = await postSalesDoc(f, {
      docType: 'INVOICE',
      partnerId: customerId,
      lines: [
        {
          itemId: await newStockItem(f, 'SPOOF'),
          uomId: f.ctx.uomPcsId,
          qty: '1.000000',
          unitPrice: '10.0000',
        },
      ],
    });

    const res = await f.client.post('/accounting/journals', {
      postingDate: POSTING_DATE,
      sourceModule: 'sales',
      sourceDocType: 'SALES_INVOICE',
      sourceDocId: invoice.id,
      sourceDocNumber: invoice.docNumber,
      memo: 'spoofed provenance',
      lines: [
        { accountId: expense, debit: '5.0000', credit: '0.0000' },
        { accountId: cash, debit: '0.0000', credit: '5.0000' },
      ],
    });
    assertStatus(res, [200, 201], 'Manual journal with spoofed provenance');
    const je = unwrapData<{ id: string; sourceModule: string; sourceDocType: string; sourceDocId: string }>(res);
    expect(je.sourceModule).toBe('ACCOUNTING');
    expect(je.sourceDocType).toBe('MANUAL_JOURNAL');
    expect(je.sourceDocId).toBe(je.id);
    assertStatus(await f.client.post(`/accounting/journals/${je.id}/reverse`, {}), [200, 201], 'Reverse manual journal');
    expect(await collectLedgerViolations({ journalEntryIds: [je.id] })).toEqual([]);
  });

  it('m1: control accounts need accounting:journal:post_control (403 for a journal clerk, allowed for admin)', async () => {
    const f = await loginAdminFixture();
    const clerk = await restrictedJournalClient(f);
    const ar = await accountIdByCode(f.ctx.companyId, '1120');
    const revenue = await accountIdByCode(f.ctx.companyId, '4110');
    const cash = await accountIdByCode(f.ctx.companyId, '1111');
    const expense = await accountIdByCode(f.ctx.companyId, '5210');
    const customerId = await createCustomerFixture(f, 'CTRL');

    const arJournal = {
      postingDate: POSTING_DATE,
      memo: 'manual AR touch',
      lines: [
        { accountId: ar, partnerId: customerId, debit: '777.0000', credit: '0.0000' },
        { accountId: revenue, debit: '0.0000', credit: '777.0000' },
      ],
    };
    assertErrorEnvelope(await clerk.post('/accounting/journals', arJournal), [403], 'Clerk posts to AR');

    // ordinary accounts remain open to the clerk
    const plain = await clerk.post('/accounting/journals', {
      postingDate: POSTING_DATE,
      lines: [
        { accountId: expense, debit: '5.0000', credit: '0.0000' },
        { accountId: cash, debit: '0.0000', credit: '5.0000' },
      ],
    });
    assertStatus(plain, [200, 201], 'Clerk posts to ordinary accounts');

    // administrators hold *:*:* and therefore post_control
    const adminPost = await f.client.post('/accounting/journals', arJournal);
    assertStatus(adminPost, [200, 201], 'Admin posts to AR');
    const adminJe = unwrapData<{ id: string }>(adminPost);
    assertStatus(await f.client.post(`/accounting/journals/${adminJe.id}/reverse`, {}), [200, 201], 'Cleanup reversal');
  });

  it('m3: a manual-journal reversal dated before the original posting date is rejected (422)', async () => {
    const f = await loginAdminFixture();
    const cash = await accountIdByCode(f.ctx.companyId, '1111');
    const expense = await accountIdByCode(f.ctx.companyId, '5210');
    const res = await f.client.post('/accounting/journals', {
      postingDate: POSTING_DATE,
      lines: [
        { accountId: expense, debit: '9.0000', credit: '0.0000' },
        { accountId: cash, debit: '0.0000', credit: '9.0000' },
      ],
    });
    const je = unwrapData<{ id: string }>(res);
    assertErrorEnvelope(
      await f.client.post(`/accounting/journals/${je.id}/reverse`, { postingDate: '2026-11-01' }),
      [422],
      'Reversal before original date',
    );
    assertStatus(
      await f.client.post(`/accounting/journals/${je.id}/reverse`, { postingDate: POSTING_DATE }),
      [200, 201],
      'Same-day reversal',
    );
  });

  describe('database-level protection (requires `pnpm --filter @erp/database db:harden`)', () => {
    const isHardened = async () =>
      (
        await ledgerQuery(
          "SELECT 1 FROM pg_trigger WHERE tgname IN ('trg_journal_entry_lines_append_only','trg_journal_entries_guard','trg_stock_ledger_entries_append_only','trg_audit_logs_append_only')",
        )
      ).length === 4;

    const expectRejected = async (sql: string, params: unknown[] = []) => {
      await withLedgerDb(async (pg) => {
        await expect(pg.query(sql, params)).rejects.toThrow(/append-only|not allowed|duplicate key/i);
      });
    };

    it('rejects UPDATE/DELETE on journal lines, journals, stock ledger and audit logs; journals keep a single contra', async (t) => {
      if (!(await isHardened())) {
        t.skip();
        return;
      }
      const f = await loginAdminFixture();
      const item = await newStockItem(f, 'TRIG');
      const adj = await adjustStock(f, item, '3.000000', '10.0000');
      const jeId = adj.journalEntryId!;

      await expectRejected('UPDATE journal_entry_lines SET debit = debit + 1 WHERE journal_entry_id = $1', [jeId]);
      await expectRejected('DELETE FROM journal_entry_lines WHERE journal_entry_id = $1', [jeId]);
      await expectRejected("UPDATE journal_entries SET memo = 'tampered' WHERE id = $1", [jeId]);
      await expectRejected('DELETE FROM journal_entries WHERE id = $1', [jeId]);
      await expectRejected("UPDATE journal_entries SET status = 'REVERSED' WHERE id = $1", [jeId]);
      await expectRejected('UPDATE stock_ledger_entries SET total_cost = 1 WHERE voucher_id = $1', [adj.voucherId]);
      await expectRejected('DELETE FROM stock_ledger_entries WHERE voucher_id = $1', [adj.voucherId]);
      await expectRejected("UPDATE audit_logs SET action = 'X' WHERE entity_id = $1", [adj.voucherId]);
      await expectRejected('DELETE FROM audit_logs WHERE entity_id = $1', [adj.voucherId]);

      // the legitimate reversal transition still works end to end
      assertStatus(
        await f.client.post(`/inventory/vouchers/${adj.voucherType}/${adj.voucherId}/reverse`, {}),
        [200, 201],
        'Legitimate reversal under triggers',
      );
      const reversed = await ledgerQuery<{ status: string }>('SELECT status FROM journal_entries WHERE id = $1', [jeId]);
      expect(reversed[0]?.status).toBe('REVERSED');
      // a second contra for the same original is impossible (partial unique index)
      await expectRejected(
        `INSERT INTO journal_entries (company_id, branch_id, fiscal_period_id, entry_number, posting_date,
            source_module, source_doc_type, source_doc_id, source_doc_number, total_debit, total_credit,
            posted_by_user_id, reversal_of_entry_id)
         SELECT company_id, branch_id, fiscal_period_id, 'DUP-' || id::text, posting_date, source_module,
                'JOURNAL_REVERSAL', id, entry_number, total_debit, total_credit, posted_by_user_id, id
           FROM journal_entries WHERE id = $1`,
        [jeId],
      );
    });
  });
});
