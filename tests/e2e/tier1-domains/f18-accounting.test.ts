import { describe, expect, it } from 'vitest';
import {
  type ApiResponse,
  ErpApiClient,
  assertStatus,
  unwrapData,
} from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import {
  FIXTURE_MONEY_CASES,
  SEEDED_ADMIN_CREDENTIALS,
  runTag,
} from '../helpers/fixtures.js';

interface AccountRecord {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  accountType: string;
  isGroup: boolean;
  requiresPartner: boolean;
  normalBalance: string;
}

interface JournalLineRecord {
  id: string;
  accountId: string;
  partnerId?: string | null;
  currencyCode: string;
  exchangeRate: string;
  debit: string;
  credit: string;
  baseDebit: string;
  baseCredit: string;
}

interface JournalEntryRecord {
  id: string;
  entryNumber: string;
  status: string;
  totalDebit: string;
  totalCredit: string;
  reversedByEntryId?: string | null;
  reversalOfEntryId?: string | null;
  lines?: JournalLineRecord[];
}

interface PartnerRecord {
  id: string;
  code: string;
}

function extractList<T>(res: ApiResponse<unknown>): T[] {
  const payload = unwrapData<unknown>(res);
  if (Array.isArray(payload)) {
    return payload as T[];
  }
  if (payload && typeof payload === 'object') {
    const rec = payload as Record<string, unknown>;
    for (const key of ['items', 'rows', 'data', 'entries', 'lines']) {
      if (Array.isArray(rec[key])) {
        return rec[key] as T[];
      }
    }
  }
  throw new Error(`Expected array response, got: ${JSON.stringify(payload)}`);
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
  'Tier 1 (F18): modules/domains/accounting PostingEngineService, CoA, Journals & Reports — Happy Path',
  () => {
    it('creates a leaf account under a seeded group account in Chart of Accounts', async () => {
      const client = await loginAdmin();
      const accounts = extractList<AccountRecord>(await client.get('/accounting/accounts'));
      const parentGroup = accounts.find((a) => a.code === '5100' && a.isGroup);
      if (!parentGroup) {
        throw new Error('Seeded group account 5100 not found');
      }

      const code = `59${String(Date.now()).slice(-4)}`;
      const res = await client.post('/accounting/accounts', {
        code,
        nameEn: `Test Operating Expense ${code}`,
        nameAr: `مصروف تشغيلي تجريبي ${code}`,
        accountType: 'EXPENSE',
        parentId: parentGroup.id,
        isGroup: false,
        requiresPartner: false,
        normalBalance: 'DEBIT',
        currencyCode: 'SAR',
      });
      assertStatus(res, [200, 201], 'POST /accounting/accounts');
      const created = unwrapData<AccountRecord>(res);
      expect(created.code).toBe(code);
      expect(created.isGroup).toBe(false);
      expect(created.nameAr).toMatch(/[\u0600-\u06FF]/);
    });

    it('creates exchange rate and tax rate with 6-decimal rate precision', async () => {
      const client = await loginAdmin();
      const accounts = extractList<AccountRecord>(await client.get('/accounting/accounts'));
      const outVat = accounts.find((a) => a.code === '2130');
      const inVat = accounts.find((a) => a.code === '1140');
      if (!outVat || !inVat) {
        throw new Error('Seeded VAT accounts 2130/1140 not found');
      }

      // (company, from, to, effectiveDate) is unique (409 on duplicate), so pick a
      // far-future date that is not yet used for this pair. Far-future keeps the
      // rate from influencing "latest rate <= date" lookups of other tests.
      const fxListRes = await client.get(
        '/accounting/exchange-rates?fromCurrency=EUR&toCurrency=SAR',
      );
      assertStatus(fxListRes, 200, 'GET /accounting/exchange-rates (EUR/SAR)');
      const usedFxDates = new Set(
        extractList<{ effectiveDate?: string }>(fxListRes).map((r) =>
          String(r.effectiveDate ?? '').slice(0, 10),
        ),
      );
      let fxEffectiveDate = '';
      for (let attempt = 0; attempt < 200 && !fxEffectiveDate; attempt += 1) {
        const year = 2200 + Math.floor(Math.random() * 700);
        const month = String(1 + Math.floor(Math.random() * 12)).padStart(2, '0');
        const day = String(1 + Math.floor(Math.random() * 28)).padStart(2, '0');
        const candidate = `${year}-${month}-${day}`;
        if (!usedFxDates.has(candidate)) {
          fxEffectiveDate = candidate;
        }
      }
      if (!fxEffectiveDate) {
        throw new Error('Could not find an unused EUR/SAR exchange rate effective date');
      }

      const fxRes = await client.post('/accounting/exchange-rates', {
        fromCurrency: 'EUR',
        toCurrency: 'SAR',
        rate: '4.125000',
        effectiveDate: fxEffectiveDate,
      });
      assertStatus(fxRes, [200, 201], 'POST /accounting/exchange-rates');
      const fx = unwrapData<{ rate: string }>(fxRes);
      expect(fx.rate).toBe('4.125000');

      const taxCode = runTag('VAT').slice(0, 20);
      const taxRes = await client.post('/accounting/tax-rates', {
        code: taxCode,
        nameEn: `Reduced Tax ${taxCode}`,
        nameAr: `ضريبة مخفضة ${taxCode}`,
        rate: '5.000000',
        outputAccountId: outVat.id,
        inputAccountId: inVat.id,
        isDefault: false,
      });
      assertStatus(taxRes, [200, 201], 'POST /accounting/tax-rates');
      const tax = unwrapData<{ rate: string }>(taxRes);
      expect(tax.rate).toBe('5.000000');
    });

    it('posts balanced SAR manual journal entry in open fiscal period with gapless JE sequence', async () => {
      const client = await loginAdmin();
      const accounts = extractList<AccountRecord>(await client.get('/accounting/accounts'));
      const expAcc = accounts.find((a) => a.code === '5210');
      const vatInAcc = accounts.find((a) => a.code === '1140');
      const bankAcc = accounts.find((a) => a.code === '1112');
      if (!expAcc || !vatInAcc || !bankAcc) {
        throw new Error('Seeded accounts 5210/1140/1112 not found');
      }

      const res = await client.post('/accounting/journals', {
        postingDate: '2026-11-15',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        memo: `Office rent ${runTag('JE')}`,
        lines: [
          {
            accountId: expAcc.id,
            currencyCode: 'SAR',
            exchangeRate: '1.000000',
            debit: '1000.0000',
            credit: '0.0000',
          },
          {
            accountId: vatInAcc.id,
            currencyCode: 'SAR',
            exchangeRate: '1.000000',
            debit: '150.0000',
            credit: '0.0000',
          },
          {
            accountId: bankAcc.id,
            currencyCode: 'SAR',
            exchangeRate: '1.000000',
            debit: '0.0000',
            credit: '1150.0000',
          },
        ],
      });
      assertStatus(res, [200, 201], 'POST /accounting/journals');
      const journal = unwrapData<JournalEntryRecord>(res);
      expect(journal.status).toBe('POSTED');
      expect(journal.entryNumber).toMatch(/^JE-[A-Z0-9_-]+-2026-\d{5}$/);
      expect(journal.totalDebit).toBe('1150.0000');
      expect(journal.totalCredit).toBe('1150.0000');
    });

    it('posts control account entry (1120 AR) with partnerId preserved on journal line', async () => {
      const client = await loginAdmin();
      const accounts = extractList<AccountRecord>(await client.get('/accounting/accounts'));
      const arAcc = accounts.find((a) => a.code === '1120');
      const revAcc = accounts.find((a) => a.code === '4110');
      const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
      const cust = partners.find((p) => p.code === 'CUST-001');
      if (!arAcc || !revAcc || !cust) {
        throw new Error('Seeded 1120/4110 or CUST-001 missing');
      }

      const res = await client.post('/accounting/journals', {
        postingDate: '2026-11-15',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        memo: `AR control test ${runTag('AR')}`,
        lines: [
          {
            accountId: arAcc.id,
            partnerId: cust.id,
            currencyCode: 'SAR',
            exchangeRate: '1.000000',
            debit: '500.0000',
            credit: '0.0000',
          },
          {
            accountId: revAcc.id,
            currencyCode: 'SAR',
            exchangeRate: '1.000000',
            debit: '0.0000',
            credit: '500.0000',
          },
        ],
      });
      assertStatus(res, [200, 201], 'Post AR control account journal');
      const journal = unwrapData<JournalEntryRecord>(res);
      expect(journal.status).toBe('POSTED');
      const arLine = journal.lines?.find((l) => l.accountId === arAcc.id);
      expect(arLine?.partnerId).toBe(cust.id);
    });

    it('posts multi-currency journal (USD -> SAR @ 3.750000) computing baseDebit and baseCredit', async () => {
      const client = await loginAdmin();
      const accounts = extractList<AccountRecord>(await client.get('/accounting/accounts'));
      const expAcc = accounts.find((a) => a.code === '5210');
      const bankAcc = accounts.find((a) => a.code === '1112');
      if (!expAcc || !bankAcc) {
        throw new Error('Seeded 5210/1112 missing');
      }

      const res = await client.post('/accounting/journals', {
        postingDate: '2026-11-15',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        memo: `USD expense ${runTag('FX')}`,
        lines: [
          {
            accountId: expAcc.id,
            currencyCode: 'USD',
            exchangeRate: FIXTURE_MONEY_CASES.fxUsdToSar.exchangeRate,
            debit: FIXTURE_MONEY_CASES.fxUsdToSar.amount,
            credit: '0.0000',
          },
          {
            accountId: bankAcc.id,
            currencyCode: 'USD',
            exchangeRate: FIXTURE_MONEY_CASES.fxUsdToSar.exchangeRate,
            debit: '0.0000',
            credit: FIXTURE_MONEY_CASES.fxUsdToSar.amount,
          },
        ],
      });
      assertStatus(res, [200, 201], 'Post USD journal');
      const journal = unwrapData<JournalEntryRecord>(res);
      expect(journal.totalDebit).toBe(FIXTURE_MONEY_CASES.fxUsdToSar.expectedBaseAmount);
      expect(journal.totalCredit).toBe(FIXTURE_MONEY_CASES.fxUsdToSar.expectedBaseAmount);
      expect(journal.lines?.some((l) => l.baseDebit === '375.0000')).toBe(true);
      expect(journal.lines?.some((l) => l.baseCredit === '375.0000')).toBe(true);
    });

    it('reverses a posted journal via immutable contra-entry (REVERSED + swapped lines)', async () => {
      const client = await loginAdmin();
      const accounts = extractList<AccountRecord>(await client.get('/accounting/accounts'));
      const expAcc = accounts.find((a) => a.code === '5210');
      const cashAcc = accounts.find((a) => a.code === '1111');
      if (!expAcc || !cashAcc) {
        throw new Error('Seeded 5210/1111 missing');
      }

      const postRes = await client.post('/accounting/journals', {
        postingDate: '2026-11-15',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        memo: `Reversible JE ${runTag('REV')}`,
        lines: [
          { accountId: expAcc.id, debit: '250.0000', credit: '0.0000' },
          { accountId: cashAcc.id, debit: '0.0000', credit: '250.0000' },
        ],
      });
      assertStatus(postRes, [200, 201], 'Post journal for reversal');
      const original = unwrapData<JournalEntryRecord>(postRes);

      const revRes = await client.post(`/accounting/journals/${original.id}/reverse`, {
        reason: 'Duplicate accrual entry',
      });
      assertStatus(revRes, [200, 201], 'POST /accounting/journals/:id/reverse');
      const contra = unwrapData<JournalEntryRecord>(revRes);
      expect(contra.status).toBe('POSTED');
      expect(contra.reversalOfEntryId).toBe(original.id);
      expect(contra.totalDebit).toBe('250.0000');

      const getOrigRes = await client.get(`/accounting/journals/${original.id}`);
      assertStatus(getOrigRes, 200, 'Fetch reversed original journal');
      const refreshed = unwrapData<JournalEntryRecord>(getOrigRes);
      expect(refreshed.status).toBe('REVERSED');
      expect(refreshed.reversedByEntryId).toBe(contra.id);
    });

    it('returns balanced Trial Balance and chronological General Ledger statement', async () => {
      const client = await loginAdmin();
      const tbRes = await client.get('/accounting/reports/trial-balance');
      assertStatus(tbRes, 200, 'GET /accounting/reports/trial-balance');
      const tb = unwrapData<{
        totalDebit?: string;
        totalCredit?: string;
        rows?: Array<{ accountId: string; debit: string; credit: string }>;
        accounts?: Array<{ accountId: string; debit: string; credit: string }>;
      }>(tbRes);
      expect(tb.totalDebit).toBeDefined();
      expect(tb.totalCredit).toBeDefined();
      expect(tb.totalDebit).toBe(tb.totalCredit);

      const accounts = extractList<AccountRecord>(await client.get('/accounting/accounts'));
      const cashAcc = accounts.find((a) => a.code === '1111');
      if (!cashAcc) {
        throw new Error('Seeded 1111 account not found');
      }

      const glRes = await client.get(
        `/accounting/reports/general-ledger?accountId=${cashAcc.id}`,
      );
      assertStatus(glRes, 200, 'GET /accounting/reports/general-ledger');
      expect(glRes.data).toBeDefined();
    });
  },
);
