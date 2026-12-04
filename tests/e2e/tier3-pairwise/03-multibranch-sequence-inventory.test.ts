import { describe, expect, it } from 'vitest';
import {
  ErpApiClient,
  assertErrorEnvelope,
  assertStatus,
  unwrapData,
} from '../helpers/api-client.js';
import {
  REQUIRE_M1,
  hasDatabasePackage,
  hasSharedPackage,
  loadDatabaseModule,
  shouldRunLiveApi,
} from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';
import { readTextRel } from '../helpers/workspace-inspector.js';

interface SchemaModule {
  branches: Record<string, unknown>;
  warehouses: Record<string, unknown>;
  documentSequences: Record<string, unknown>;
  stockBalances: Record<string, unknown>;
  stockLedgerEntries: Record<string, unknown>;
  journalEntries: Record<string, unknown>;
}

interface SeedModule {
  seedUuid: (groupHex: string, seq: number) => string;
}

function extractRows(payload: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(payload)) {
    return payload as Array<Record<string, unknown>>;
  }
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    for (const key of ['items', 'rows', 'records', 'balances']) {
      if (Array.isArray(obj[key])) {
        return obj[key] as Array<Record<string, unknown>>;
      }
    }
  }
  return [];
}

async function resolveByCode(
  client: ErpApiClient,
  route: string,
  code: string,
): Promise<{ id: string }> {
  const res = await client.get(route);
  assertStatus(res, 200, `GET ${route}`);
  const rows = extractRows(unwrapData<unknown>(res));
  const row = rows.find((r) => r.code === code) ?? rows[0];
  if (!row || typeof row.id !== 'string') {
    throw new Error(`Unable to resolve ${code} from ${route}`);
  }
  return { id: row.id };
}

async function getJedSequenceNextNumber(
  client: ErpApiClient,
  jedBranchId: string,
  docType: string,
  fiscalYear = 2026,
): Promise<{ nextNumber: number; padding: number }> {
  const res = await client.get(`/sequences?branchId=${encodeURIComponent(jedBranchId)}`);
  assertStatus(res, 200, `GET /sequences?branchId=${jedBranchId}`);
  const rows = extractRows(unwrapData<unknown>(res));
  const seq = rows.find((r) => r.docType === docType && Number(r.fiscalYear) === fiscalYear);
  if (!seq || typeof seq.nextNumber !== 'number') {
    throw new Error(`Missing sequence (${docType}, ${fiscalYear}) for branch ${jedBranchId}`);
  }
  return {
    nextNumber: seq.nextNumber,
    padding: typeof seq.padding === 'number' ? seq.padding : 5,
  };
}

describe('Tier 3 Pairwise (03): Multi-Branch × Sequences × Inventory × Accounting', () => {
  describe.skipIf((!hasSharedPackage() || !hasDatabasePackage()) && !REQUIRE_M1)(
    'Deterministic Multi-Branch Schema & Seed Contracts',
    () => {
      it('verifies Drizzle multi-branch schema isolation and deterministic RYD/JED warehouse & sequence seed contracts', async () => {
        const schema = await loadDatabaseModule<SchemaModule>('schema');
        const seed = await loadDatabaseModule<SeedModule>('seed');

        expect(schema.branches).toHaveProperty('companyId');
        expect(schema.warehouses).toHaveProperty('branchId');
        expect(schema.documentSequences).toHaveProperty('branchId');
        expect(schema.stockBalances).toHaveProperty('warehouseId');
        expect(schema.stockLedgerEntries).toHaveProperty('branchId');
        expect(schema.journalEntries).toHaveProperty('branchId');

        const rydId = seed.seedUuid('10000002', 1);
        const jedId = seed.seedUuid('10000002', 2);
        expect(rydId).not.toBe(jedId);

        const seedSource = readTextRel('packages/database/src/seed.ts');
        expect(seedSource).toContain('WH-RYD');
        expect(seedSource).toContain('WH-JED');
        for (const dt of ['SQ', 'SO', 'DN', 'SINV', 'SCN', 'PO', 'GRN', 'BILL', 'BDN', 'PAY', 'JE', 'STKA', 'STKT']) {
          expect(seedSource).toContain(`'${dt}'`);
        }
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi())('Live Multi-Branch Sequence & Inventory Integration', () => {
    it('isolates RYD and JED branch sequences and executes inter-warehouse Stock Transfer preserving MWA cost', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const tag = runTag('BR_IT');

      const rydBranch = await resolveByCode(client, '/org/branches', 'RYD');
      const jedBranch = await resolveByCode(client, '/org/branches', 'JED');
      const whRyd = await resolveByCode(client, '/inventory/warehouses', 'WH-RYD');
      const whJed = await resolveByCode(client, '/inventory/warehouses', 'WH-JED');
      const uom = await resolveByCode(client, '/master-data/uoms', 'PCS');

      const itemRes = await client.post('/master-data/items', {
        sku: tag,
        nameEn: `Transfer Item ${tag}`,
        nameAr: `صنف تحويل ${tag}`,
        baseUomId: uom.id,
        itemType: 'STOCK',
        standardCost: '50.0000',
        salePrice: '80.0000',
      });
      assertStatus(itemRes, [200, 201], 'Create transfer item');
      const item = unwrapData<{ id: string }>(itemRes);

      assertStatus(
        await client.post('/inventory/adjustments', {
          warehouseId: whRyd.id,
          postingDate: '2026-11-29',
          reason: `Seed RYD stock ${tag}`,
          lines: [{ itemId: item.id, uomId: uom.id, qtyDelta: '10.000000', unitCost: '50.0000' }],
        }),
        [200, 201],
        'Adjust WH-RYD +10',
      );

      const xferRes = await client.post('/inventory/transfers', {
        fromWarehouseId: whRyd.id,
        toWarehouseId: whJed.id,
        postingDate: '2026-11-29',
        notes: `Transfer ${tag}`,
        lines: [{ itemId: item.id, uomId: uom.id, qty: '4.000000' }],
      });
      assertStatus(xferRes, [200, 201], 'Transfer WH-RYD -> WH-JED');

      const rydBalRes = await client.get(
        `/inventory/balances?warehouseId=${encodeURIComponent(whRyd.id)}&itemId=${encodeURIComponent(item.id)}`,
      );
      assertStatus(rydBalRes, 200, 'Fetch RYD balance');
      const rydRows = extractRows(unwrapData<unknown>(rydBalRes));
      const rydRow = rydRows.find((r) => r.itemId === item.id) ?? rydRows[0];
      expect(rydRow?.qtyOnHand).toBe('6.000000');

      const jedBalRes = await client.get(
        `/inventory/balances?warehouseId=${encodeURIComponent(whJed.id)}&itemId=${encodeURIComponent(item.id)}`,
      );
      assertStatus(jedBalRes, 200, 'Fetch JED balance');
      const jedRows = extractRows(unwrapData<unknown>(jedBalRes));
      const jedRow = jedRows.find((r) => r.itemId === item.id) ?? jedRows[0];
      expect(jedRow?.qtyOnHand).toBe('4.000000');
      expect(jedRow?.avgUnitCost).toBe('50.0000');

      client.setScope({ branchId: rydBranch.id });
      const seqRyd = unwrapData<{ formattedNumber: string }>(
        await client.post('/sequences/next', { docType: 'SINV', date: '2026-11-29' }),
      );
      client.setScope({ branchId: jedBranch.id });
      const seqJed = unwrapData<{ formattedNumber: string }>(
        await client.post('/sequences/next', { docType: 'SINV', date: '2026-11-29' }),
      );
      expect(seqRyd.formattedNumber).toContain('-RYD-2026-');
      expect(seqJed.formattedNumber).toContain('-JED-2026-');
    });

    it('rolls back sequence increment atomically when negative-stock Delivery fails in JED branch (zero sequence gaps)', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const tag = runTag('BR_GAP');

      const jedBranch = await resolveByCode(client, '/org/branches', 'JED');
      const whJed = await resolveByCode(client, '/inventory/warehouses', 'WH-JED');
      const uom = await resolveByCode(client, '/master-data/uoms', 'PCS');
      const partner = await resolveByCode(client, '/master-data/partners', 'CUST-001');

      const itemRes = await client.post('/master-data/items', {
        sku: tag,
        nameEn: `Zero Stock ${tag}`,
        nameAr: `مخزون صفر ${tag}`,
        baseUomId: uom.id,
        itemType: 'STOCK',
        standardCost: '10.0000',
        salePrice: '20.0000',
        allowNegativeStock: false,
      });
      assertStatus(itemRes, [200, 201], 'Create zero-stock item');
      const item = unwrapData<{ id: string }>(itemRes);

      client.setScope({ branchId: jedBranch.id });

      // 1. Verify STKA sequence rolls back atomically when negative-stock adjustment fails
      const beforeStkaSeq = await getJedSequenceNextNumber(client, jedBranch.id, 'STKA', 2026);
      const negAdjRes = await client.post('/inventory/adjustments', {
        warehouseId: whJed.id,
        postingDate: '2026-11-29',
        reason: `Negative stock attempt ${tag}`,
        lines: [{ itemId: item.id, uomId: uom.id, qtyDelta: '-999999.000000' }],
      });
      assertErrorEnvelope(negAdjRes, [400, 409, 422], 'Reject negative-stock adjustment in WH-JED');
      const afterStkaSeq = await getJedSequenceNextNumber(client, jedBranch.id, 'STKA', 2026);
      expect(afterStkaSeq.nextNumber).toBe(beforeStkaSeq.nextNumber);

      // 2. Verify actual 'DN' sequence in JED has zero gap when negative-stock Delivery fails
      const beforeCreateDnSeq = await getJedSequenceNextNumber(client, jedBranch.id, 'DN', 2026);
      const dnRes = await client.post('/sales/documents', {
        branchId: jedBranch.id,
        docType: 'DELIVERY',
        partnerId: partner.id,
        warehouseId: whJed.id,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: uom.id, qty: '999999.000000', unitPrice: '20.0000' }],
      });
      if (dnRes.ok) {
        const dn = unwrapData<{ id: string }>(dnRes);
        const subFail = await client.post(`/sales/documents/${dn.id}/submit`, {});
        assertStatus(subFail, [200, 201], 'Submit negative-stock DN before post');
        if (unwrapData<{ status?: string }>(subFail).status === 'PENDING_APPROVAL') {
          assertStatus(
            await client.post(`/sales/documents/${dn.id}/approve`, { comment: 'Pre-post check' }),
            [200, 201],
            'Approve negative-stock DN before post',
          );
        }
        const beforePostDnSeq = await getJedSequenceNextNumber(client, jedBranch.id, 'DN', 2026);
        const postFail = await client.post(`/sales/documents/${dn.id}/post`, {});
        assertErrorEnvelope(postFail, [400, 409, 422], 'Reject negative-stock DN post in JED');
        const afterPostDnSeq = await getJedSequenceNextNumber(client, jedBranch.id, 'DN', 2026);
        expect(afterPostDnSeq.nextNumber).toBe(beforePostDnSeq.nextNumber);
      } else {
        assertErrorEnvelope(dnRes, [400, 409, 422], 'Reject negative-stock DN create in JED');
        const afterCreateDnSeq = await getJedSequenceNextNumber(client, jedBranch.id, 'DN', 2026);
        expect(afterCreateDnSeq.nextNumber).toBe(beforeCreateDnSeq.nextNumber);
      }

      // 3. Adjust +1 PCS in WH-JED and post a valid small Delivery confirming gapless DN-JED-2026-XXXXX continuity
      assertStatus(
        await client.post('/inventory/adjustments', {
          warehouseId: whJed.id,
          postingDate: '2026-11-29',
          reason: `Top up +1 for valid DN ${tag}`,
          lines: [{ itemId: item.id, uomId: uom.id, qtyDelta: '1.000000', unitCost: '10.0000' }],
        }),
        [200, 201],
        'Adjust WH-JED +1',
      );
      const expectedNextDn = await getJedSequenceNextNumber(client, jedBranch.id, 'DN', 2026);
      const validDnRes = await client.post('/sales/documents', {
        branchId: jedBranch.id,
        docType: 'DELIVERY',
        partnerId: partner.id,
        warehouseId: whJed.id,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: uom.id, qty: '1.000000', unitPrice: '20.0000' }],
      });
      assertStatus(validDnRes, [200, 201], 'Create valid 1 PCS Delivery in JED');
      const validDn = unwrapData<{ id: string }>(validDnRes);
      assertStatus(await client.post(`/sales/documents/${validDn.id}/submit`, {}), [200, 201], 'Submit valid DN');
      const postedDn = unwrapData<{ docNumber: string; status: string }>(
        await (async () => {
          const p = await client.post(`/sales/documents/${validDn.id}/post`, {});
          assertStatus(p, [200, 201], 'Post valid DN');
          return p;
        })(),
      );
      expect(postedDn.status).toBe('POSTED');
      const expectedSeqStr = String(expectedNextDn.nextNumber).padStart(expectedNextDn.padding, '0');
      expect(postedDn.docNumber).toBe(`DN-JED-2026-${expectedSeqStr}`);
      const afterValidDnSeq = await getJedSequenceNextNumber(client, jedBranch.id, 'DN', 2026);
      expect(afterValidDnSeq.nextNumber).toBe(expectedNextDn.nextNumber + 1);
    });
  });
});
