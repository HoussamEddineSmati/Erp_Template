import { describe, expect, it } from 'vitest';
import { REQUIRE_M1, hasSharedPackage, loadSharedModule } from '../helpers/env.js';
import { FIXTURE_QR_CASES } from '../helpers/fixtures.js';

describe.skipIf(!hasSharedPackage() && !REQUIRE_M1)(
  'Tier 2 (F4): @erp/shared Lifecycle, RBAC, QR, DTOs & i18n — Boundary & Rejection Cases',
  () => {
    it('rejects illegal document lifecycle jumps (DRAFT->POSTED, POSTED->DRAFT, REVERSED->*, self-transitions)', async () => {
      const lifecycle = await loadSharedModule<{
        canTransition: (from: string, to: string) => boolean;
        assertValidTransition: (from: string, to: string) => void;
      }>('document-lifecycle');

      const illegal = [
        ['DRAFT', 'POSTED'],
        ['POSTED', 'DRAFT'],
        ['POSTED', 'APPROVED'],
        ['REVERSED', 'DRAFT'],
        ['REVERSED', 'POSTED'],
        ['DRAFT', 'DRAFT'],
      ] as const;

      for (const [from, to] of illegal) {
        expect(lifecycle.canTransition(from, to), `${from} -> ${to} must be false`).toBe(false);
        expect(() => lifecycle.assertValidTransition(from, to)).toThrow();
      }
    });

    it('encodes ZATCA TLV Tag 1 using UTF-8 byte length (not UTF-16 char length) for Arabic names & rejects corrupt Base64', async () => {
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

      const arabicSample = FIXTURE_QR_CASES.arabicInvoice;
      const b64 = qr.encodeZatcaTlvQr({
        sellerName: arabicSample.sellerName,
        vatNumber: arabicSample.vatNumber,
        timestampIso: arabicSample.timestamp,
        totalWithVat: arabicSample.invoiceTotal,
        vatTotal: arabicSample.vatTotal,
      });
      const rawBytes = Buffer.from(b64, 'base64');

      expect(rawBytes[0]).toBe(1);
      const expectedUtf8Len = Buffer.byteLength(arabicSample.sellerName, 'utf8');
      expect(expectedUtf8Len).toBeGreaterThan(arabicSample.sellerName.length);
      expect(rawBytes[1]).toBe(expectedUtf8Len);

      expect(() => qr.decodeZatcaTlvQr('!!!not-base64!!!')).toThrow();
      expect(() =>
        qr.encodeZatcaTlvQr({
          sellerName: 'A'.repeat(260),
          vatNumber: arabicSample.vatNumber,
          timestampIso: arabicSample.timestamp,
          totalWithVat: arabicSample.invoiceTotal,
          vatTotal: arabicSample.vatTotal,
        }),
      ).toThrow();
    });

    it('RBAC hasPermission rejects missing, malformed, or unknown permissions', async () => {
      const perms = await loadSharedModule<{
        hasPermission: (granted: string[], required: string) => boolean;
      }>('permissions');

      expect(perms.hasPermission([], 'sales:invoice:read')).toBe(false);
      expect(perms.hasPermission(['sales:invoice:read'], 'sales:invoice:post')).toBe(false);
      expect(perms.hasPermission(['sales:invoice:read'], 'invalid-perm-format')).toBe(false);
    });

    it('Zod DTOs reject invalid emails, empty passwords, and empty objects', async () => {
      const dto = await loadSharedModule<
        Record<string, { safeParse?: (v: unknown) => { success: boolean } }>
      >('dto');
      const loginSchema = Object.entries(dto).find(([k]) => /loginSchema/i.test(k))?.[1];
      expect(loginSchema).toBeDefined();
      expect(loginSchema!.safeParse!({ email: 'not-an-email', password: '' }).success).toBe(false);

      const schemas = Object.values(dto).filter(
        (s) => s && typeof s === 'object' && typeof s.safeParse === 'function',
      );
      expect(schemas.length).toBeGreaterThan(0);
      for (const schema of schemas.slice(0, 5)) {
        expect(schema.safeParse!({}).success).toBe(false);
      }
    });

    it('enforces EN and AR i18n dictionary key-set parity with zero empty strings', async () => {
      const i18n = await loadSharedModule<{
        getDictionary?: (locale: 'en' | 'ar') => Record<string, unknown>;
        en?: Record<string, unknown>;
        ar?: Record<string, unknown>;
      }>('i18n');

      const enDict = i18n.getDictionary ? i18n.getDictionary('en') : (i18n.en ?? {});
      const arDict = i18n.getDictionary ? i18n.getDictionary('ar') : (i18n.ar ?? {});

      function flattenKeys(obj: Record<string, unknown>, prefix = ''): Map<string, string> {
        const out = new Map<string, string>();
        for (const [k, v] of Object.entries(obj)) {
          const full = prefix ? `${prefix}.${k}` : k;
          if (v && typeof v === 'object' && !Array.isArray(v)) {
            for (const [ck, cv] of flattenKeys(v as Record<string, unknown>, full)) {
              out.set(ck, cv);
            }
          } else {
            out.set(full, String(v ?? ''));
          }
        }
        return out;
      }

      const enFlat = flattenKeys(enDict);
      const arFlat = flattenKeys(arDict);

      expect([...enFlat.keys()].sort()).toEqual([...arFlat.keys()].sort());
      for (const [key, val] of [...enFlat.entries(), ...arFlat.entries()]) {
        expect(val.trim().length, `Empty i18n string at key ${key}`).toBeGreaterThan(0);
      }
    });
  },
);
