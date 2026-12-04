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
} from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';
import {
  createAndPostGrn,
  createStockItem,
  extractArray,
  fetchStockBalance,
  resolveSeededContext,
} from './_scenario-helpers.js';

interface PermissionsModule {
  resolveEffectiveScope: (scopes: readonly string[]) => string;
  hasPermission: (granted: readonly string[], required: string) => boolean;
}

interface DtoModule {
  stockTransferSchema: { safeParse: (v: unknown) => { success: boolean } };
}

describe('Tier 4 Scenario S07: Inter-Branch Warehouse Transfer & Branch-Scoped User Isolation', () => {
  describe.skipIf(!isWorkspaceReady() && !REQUIRE_M1)(
    'Deterministic S07 Scope Resolution & Transfer DTO Contracts',
    () => {
      it('verifies resolveEffectiveScope, wildcard permission matching, and distinct warehouse validation in stockTransferSchema', async () => {
        const perms = await loadSharedModule<PermissionsModule>('permissions');
        const dto = await loadSharedModule<DtoModule>('dto');

        expect(perms.resolveEffectiveScope(['OWN', 'BRANCH'])).toBe('BRANCH');
        expect(perms.resolveEffectiveScope(['BRANCH', 'ALL'])).toBe('ALL');
        expect(perms.hasPermission(['sales:*:*'], 'sales:invoice:post')).toBe(true);
        expect(perms.hasPermission(['sales:invoice:read'], 'sales:invoice:post')).toBe(false);

        const whA = '11111111-1111-4111-8111-111111111111';
        const whB = '22222222-2222-4222-8222-222222222222';
        const itemId = '33333333-3333-4333-8333-333333333333';

        expect(
          dto.stockTransferSchema.safeParse({
            fromWarehouseId: whA,
            toWarehouseId: whB,
            postingDate: '2026-11-29',
            lines: [{ itemId, qty: '4.000000' }],
          }).success,
        ).toBe(true);

        expect(
          dto.stockTransferSchema.safeParse({
            fromWarehouseId: whA,
            toWarehouseId: whA,
            postingDate: '2026-11-29',
            lines: [{ itemId, qty: '4.000000' }],
          }).success,
        ).toBe(false);
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi())('Live S07 Inter-Branch Transfer & ScopeGuard Isolation', () => {
    it('transfers 4 PCS WH-RYD -> WH-JED preserving 500.0000 MWA and enforces JED-only ScopeGuard for jeddah@erp.local', async () => {
      const adminClient = new ErpApiClient();
      assertStatus(
        await adminClient.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const ctx = await resolveSeededContext(adminClient);
      const tag = runTag('S07');
      const item = await createStockItem(adminClient, ctx, tag, { standardCost: '500.0000' });

      await createAndPostGrn(adminClient, {
        partnerId: ctx.supplierId,
        warehouseId: ctx.whRydId,
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '10.000000', unitPrice: '500.0000' }],
      });

      const xferRes = await adminClient.post('/inventory/transfers', {
        fromWarehouseId: ctx.whRydId,
        toWarehouseId: ctx.whJedId,
        postingDate: '2026-11-29',
        notes: `Inter-branch transfer ${tag}`,
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '4.000000' }],
      });
      assertStatus(xferRes, [200, 201], 'Execute inter-branch stock transfer');

      expect((await fetchStockBalance(adminClient, ctx.whRydId, item.id)).qtyOnHand).toBe('6.000000');
      const jedBal = await fetchStockBalance(adminClient, ctx.whJedId, item.id);
      expect(jedBal.qtyOnHand).toBe('4.000000');
      expect(jedBal.avgUnitCost).toBe('500.0000');

      const ledgerRes = await adminClient.get(`/inventory/ledger?itemId=${encodeURIComponent(item.id)}`);
      assertStatus(ledgerRes, 200, 'Fetch stock ledger for transfer item');
      const ledgerRows = extractArray<{ qtyDelta?: string }>(ledgerRes);
      expect(ledgerRows.some((r) => r.qtyDelta === '-4.000000')).toBe(true);
      expect(ledgerRows.some((r) => r.qtyDelta === '4.000000')).toBe(true);

      // Branch-scoped user jeddah@erp.local
      const jedClient = new ErpApiClient();
      assertStatus(
        await jedClient.loginCached('jeddah@erp.local', SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'jeddah@erp.local login',
      );
      jedClient.setScope({ branchId: ctx.branchJedId });

      const jedQuoteRes = await jedClient.post('/sales/documents', {
        branchId: ctx.branchJedId,
        docType: 'QUOTATION',
        partnerId: ctx.bothPartnerId,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '1.000000', unitPrice: '700.0000' }],
      });
      assertStatus(jedQuoteRes, [200, 201], 'JED user creates quotation in JED branch');

      jedClient.setScope({ branchId: ctx.branchRydId });
      const rydAttempt = await jedClient.post('/sales/documents', {
        branchId: ctx.branchRydId,
        docType: 'QUOTATION',
        partnerId: ctx.customerId,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '1.000000', unitPrice: '700.0000' }],
      });
      assertErrorEnvelope(rydAttempt, [403], 'ScopeGuard blocks JED user from creating RYD document');
    });
  });
});
