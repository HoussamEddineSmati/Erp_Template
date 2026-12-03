import { describe, expect, it } from 'vitest';
import { REQUIRE_M1, hasSharedPackage, loadSharedModule } from '../helpers/env.js';
import { FIXTURE_QR_CASES } from '../helpers/fixtures.js';

describe.skipIf(!hasSharedPackage() && !REQUIRE_M1)(
  'Tier 1 (F4): @erp/shared Lifecycle, RBAC, ZATCA TLV QR, DTOs & i18n — Happy Path',
  () => {
    it('permits valid document lifecycle progression DRAFT -> PENDING_APPROVAL -> APPROVED -> POSTED -> REVERSED', async () => {
      const lifecycle = await loadSharedModule<{
        canTransition: (from: string, to: string) => boolean;
        assertValidTransition: (from: string, to: string) => void;
      }>('document-lifecycle');

      const chain = [
        ['DRAFT', 'PENDING_APPROVAL'],
        ['PENDING_APPROVAL', 'APPROVED'],
        ['APPROVED', 'POSTED'],
        ['POSTED', 'REVERSED'],
      ] as const;

      for (const [from, to] of chain) {
        expect(lifecycle.canTransition(from, to), `${from} -> ${to}`).toBe(true);
        expect(() => lifecycle.assertValidTransition(from, to)).not.toThrow();
      }
    });

    it('enforces RBAC module:resource:action permissions and DataScope hierarchy', async () => {
      const perms = await loadSharedModule<{
        CORE_PERMISSIONS: Record<string, Record<string, string>>;
        ALL_CORE_PERMISSIONS?: string[];
        hasPermission: (granted: string[], required: string) => boolean;
      }>('permissions');

      const permList =
        perms.ALL_CORE_PERMISSIONS ??
        Object.values(perms.CORE_PERMISSIONS).flatMap((grp) => Object.values(grp));
      expect(permList.length).toBeGreaterThan(0);
      for (const code of permList) {
        expect(code).toMatch(/^[a-z0-9_]+:[a-z0-9_]+:[a-z0-9_]+$/);
      }

      const samplePerm = permList[0] ?? '';
      expect(samplePerm.length).toBeGreaterThan(0);
      expect(perms.hasPermission([samplePerm], samplePerm)).toBe(true);
      expect(perms.hasPermission(['*:*:*'], samplePerm)).toBe(true);
    });

    it('encodes and decodes ZATCA TLV Base64 QR payloads for English and Arabic seller names', async () => {
      const qr = await loadSharedModule<{
        encodeZatcaTlvQr: (input: {
          sellerName: string;
          vatNumber: string;
          timestampIso: string;
          totalWithVat: string;
          vatTotal: string;
        }) => string;
        decodeZatcaTlvQr: (base64: string) => Record<number, string>;
      }>('einvoice-qr');

      for (const sample of [FIXTURE_QR_CASES.asciiInvoice, FIXTURE_QR_CASES.arabicInvoice]) {
        const encoded = qr.encodeZatcaTlvQr({
          sellerName: sample.sellerName,
          vatNumber: sample.vatNumber,
          timestampIso: sample.timestamp,
          totalWithVat: sample.invoiceTotal,
          vatTotal: sample.vatTotal,
        });
        expect(typeof encoded).toBe('string');
        expect(encoded).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
        const decoded = qr.decodeZatcaTlvQr(encoded);
        expect(decoded[1]).toBe(sample.sellerName);
        expect(decoded[2]).toBe(sample.vatNumber);
        expect(decoded[3]).toBe(sample.timestamp);
        expect(decoded[4]).toBe(sample.invoiceTotal);
        expect(decoded[5]).toBe(sample.vatTotal);
      }
    });

    it('validates canonical Zod v3 DTO payloads for login and ERP domain inputs', async () => {
      const dto = await loadSharedModule<
        Record<string, { safeParse?: (v: unknown) => { success: boolean } }>
      >('dto');
      const candidateSchemas = Object.entries(dto).filter(
        ([, val]) => val && typeof val === 'object' && typeof val.safeParse === 'function',
      );
      expect(candidateSchemas.length).toBeGreaterThan(0);

      const loginEntry = candidateSchemas.find(([name]) => /loginSchema/i.test(name));
      expect(loginEntry).toBeDefined();
      const parsed = loginEntry![1].safeParse!({
        email: 'admin@alnoor.erp.local',
        password: 'Password123!',
      });
      expect(parsed.success).toBe(true);
    });

    it('provides complete EN and AR i18n dictionaries with Arabic Unicode labels', async () => {
      const i18n = await loadSharedModule<{
        getDictionary?: (locale: 'en' | 'ar') => Record<string, unknown>;
        getDirection?: (locale: 'en' | 'ar') => 'ltr' | 'rtl';
        en?: Record<string, unknown>;
        ar?: Record<string, unknown>;
      }>('i18n');

      const enDict = i18n.getDictionary ? i18n.getDictionary('en') : i18n.en;
      const arDict = i18n.getDictionary ? i18n.getDictionary('ar') : i18n.ar;

      expect(enDict).toBeDefined();
      expect(arDict).toBeDefined();
      expect(Object.keys(enDict ?? {}).length).toBeGreaterThan(5);
      expect(JSON.stringify(arDict)).toMatch(/[\u0600-\u06FF]/);
      if (i18n.getDirection) {
        expect(i18n.getDirection('en')).toBe('ltr');
        expect(i18n.getDirection('ar')).toBe('rtl');
      }
    });
  },
);
