import { describe, expect, it } from 'vitest';
import { REQUIRE_M1, hasDocsArchitecture } from '../helpers/env.js';
import { existsRel, readTextRel } from '../helpers/workspace-inspector.js';

const ARCH_DOCS = [
  {
    file: 'docs/architecture/01-system-overview.md',
    requiredTerms: [/modular monolith/i, /company_id|multi-company/i, /branch_id|multi-branch/i],
  },
  {
    file: 'docs/architecture/02-platform-engines.md',
    requiredTerms: [/FOR UPDATE/i, /\{?PREFIX\}?-\{?BRANCH(?:_CODE)?\}?-\{?YYYY\}?-\{?SEQ/i, /workflow/i, /audit/i],
  },
  {
    file: 'docs/architecture/03-inventory-and-accounting-ledgers.md',
    requiredTerms: [/stock_ledger_entries/i, /journal_entries/i, /REVERSED/, /weighted average|MWA/i],
  },
  {
    file: 'docs/architecture/04-database-erd-reference.md',
    requiredTerms: [/19,\s*4|NUMERIC\(19,\s*4\)/i, /19,\s*6|NUMERIC\(19,\s*6\)/i, /org\.schema|org/i, /accounting/i],
  },
  {
    file: 'docs/architecture/05-building-the-remaining-40-percent.md',
    requiredTerms: [
      /60\/40|verticals/i,
      /WorkflowService/,
      /SequenceService/,
      /StockLedgerService/,
      /PostingEngineService/,
      /custom_data/,
    ],
  },
] as const;

describe.skipIf(!hasDocsArchitecture() && !REQUIRE_M1)(
  'Compliance 04: R1 Architecture Documentation Suite (01..05)',
  () => {
    it('all 5 architecture markdown files exist and contain substantive content (>= 500 chars)', () => {
      expect(hasDocsArchitecture()).toBe(true);
      for (const doc of ARCH_DOCS) {
        expect(existsRel(doc.file), `Missing ${doc.file}`).toBe(true);
        const content = readTextRel(doc.file);
        expect(content.trim().length, `${doc.file} is unexpectedly short`).toBeGreaterThanOrEqual(500);
      }
    });

    it('01-system-overview.md documents Modular Monolith and Multi-Company/Multi-Branch isolation', () => {
      const content = readTextRel(ARCH_DOCS[0].file);
      for (const rx of ARCH_DOCS[0].requiredTerms) {
        expect(content).toMatch(rx);
      }
    });

    it('02-platform-engines.md documents platform engines and FOR UPDATE fiscal sequences', () => {
      const content = readTextRel(ARCH_DOCS[1].file);
      for (const rx of ARCH_DOCS[1].requiredTerms) {
        expect(content).toMatch(rx);
      }
    });

    it('03-inventory-and-accounting-ledgers.md documents append-only immutable ledgers, MWA, and contra-reversals', () => {
      const content = readTextRel(ARCH_DOCS[2].file);
      for (const rx of ARCH_DOCS[2].requiredTerms) {
        expect(content).toMatch(rx);
      }
    });

    it('04-database-erd-reference.md and 05-building-the-remaining-40-percent.md document ERD precision and 60/40 extension contract', () => {
      const erd = readTextRel(ARCH_DOCS[3].file);
      for (const rx of ARCH_DOCS[3].requiredTerms) {
        expect(erd).toMatch(rx);
      }

      const ext = readTextRel(ARCH_DOCS[4].file);
      for (const rx of ARCH_DOCS[4].requiredTerms) {
        expect(ext).toMatch(rx);
      }
    });
  },
);
