-- =============================================================================
-- ERP ledger hardening (Tier 5 / M7 / F27)
--
-- Drizzle `db:push` creates tables, constraints and indexes but NOT triggers, so
-- the append-only guarantees of the ledger live here. Apply with:
--
--     pnpm --filter @erp/database db:harden
--
-- The script is idempotent (CREATE OR REPLACE FUNCTION / DROP TRIGGER IF EXISTS +
-- CREATE TRIGGER) and safe to re-run after every `db:push`. `db:seed` does NOT
-- depend on it: seeding only INSERTs into these tables.
--
-- Guarantees:
--   journal_entry_lines   : no UPDATE, no DELETE, no TRUNCATE
--   stock_ledger_entries  : no UPDATE, no DELETE, no TRUNCATE
--   audit_logs            : no UPDATE, no DELETE, no TRUNCATE
--   journal_entries       : no DELETE, no TRUNCATE; the ONLY permitted UPDATE is the
--                           reversal transition POSTED -> REVERSED that also sets
--                           reversed_by_entry_id to the contra entry which points
--                           back to the row (reversal_of_entry_id = OLD.id). Every
--                           other column must stay byte-identical.
--
-- Maintenance escape hatch (deliberately NOT available through the application):
-- a DBA who must repair data can `ALTER TABLE <t> DISABLE TRIGGER <name>` inside a
-- change-controlled transaction and re-enable it afterwards.
-- =============================================================================

CREATE OR REPLACE FUNCTION erp_forbid_ledger_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: the ledger is append-only (post a reversal instead)',
    TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION erp_guard_journal_entries() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DELETE on journal_entries is not allowed: the ledger is append-only (post a reversal instead)'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  -- TG_OP = 'UPDATE'
  IF OLD.status = 'POSTED'
     AND NEW.status = 'REVERSED'
     AND OLD.reversed_by_entry_id IS NULL
     AND NEW.reversed_by_entry_id IS NOT NULL
     AND (to_jsonb(NEW) - 'status' - 'reversed_by_entry_id')
         = (to_jsonb(OLD) - 'status' - 'reversed_by_entry_id')
     AND EXISTS (
       SELECT 1
       FROM journal_entries c
       WHERE c.id = NEW.reversed_by_entry_id
         AND c.reversal_of_entry_id = OLD.id
     )
  THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'UPDATE on journal_entries is not allowed except the POSTED -> REVERSED transition that records reversed_by_entry_id'
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

-- journal_entry_lines ---------------------------------------------------------
DROP TRIGGER IF EXISTS trg_journal_entry_lines_append_only ON journal_entry_lines;
CREATE TRIGGER trg_journal_entry_lines_append_only
  BEFORE UPDATE OR DELETE ON journal_entry_lines
  FOR EACH ROW EXECUTE FUNCTION erp_forbid_ledger_mutation();
DROP TRIGGER IF EXISTS trg_journal_entry_lines_no_truncate ON journal_entry_lines;
CREATE TRIGGER trg_journal_entry_lines_no_truncate
  BEFORE TRUNCATE ON journal_entry_lines
  FOR EACH STATEMENT EXECUTE FUNCTION erp_forbid_ledger_mutation();

-- stock_ledger_entries --------------------------------------------------------
DROP TRIGGER IF EXISTS trg_stock_ledger_entries_append_only ON stock_ledger_entries;
CREATE TRIGGER trg_stock_ledger_entries_append_only
  BEFORE UPDATE OR DELETE ON stock_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION erp_forbid_ledger_mutation();
DROP TRIGGER IF EXISTS trg_stock_ledger_entries_no_truncate ON stock_ledger_entries;
CREATE TRIGGER trg_stock_ledger_entries_no_truncate
  BEFORE TRUNCATE ON stock_ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION erp_forbid_ledger_mutation();

-- audit_logs ------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON audit_logs;
CREATE TRIGGER trg_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION erp_forbid_ledger_mutation();
DROP TRIGGER IF EXISTS trg_audit_logs_no_truncate ON audit_logs;
CREATE TRIGGER trg_audit_logs_no_truncate
  BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION erp_forbid_ledger_mutation();

-- journal_entries -------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_journal_entries_guard ON journal_entries;
CREATE TRIGGER trg_journal_entries_guard
  BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION erp_guard_journal_entries();
DROP TRIGGER IF EXISTS trg_journal_entries_no_truncate ON journal_entries;
CREATE TRIGGER trg_journal_entries_no_truncate
  BEFORE TRUNCATE ON journal_entries
  FOR EACH STATEMENT EXECUTE FUNCTION erp_forbid_ledger_mutation();

-- =============================================================================
-- credited_amount backfill (idempotent, rewrites only rows that differ)
--
-- sales_documents.credited_amount / purchase_documents.credited_amount are the running
-- total of POSTED CREDIT_NOTE / DEBIT_NOTE grand totals raised against an INVOICE / BILL.
-- Rows posted before the column existed (or edited by hand) are recomputed here from the
-- source_document_id lineage; correct rows are left untouched (no updated_at churn).
-- =============================================================================
UPDATE sales_documents AS inv
SET credited_amount = agg.total
FROM (
  SELECT i.id,
         COALESCE(
           SUM(cn.grand_total) FILTER (
             WHERE cn.doc_type = 'CREDIT_NOTE' AND cn.status = 'POSTED'
           ),
           0
         ) AS total
  FROM sales_documents i
  LEFT JOIN sales_documents cn
    ON cn.source_document_id = i.id
   AND cn.company_id = i.company_id
  WHERE i.doc_type = 'INVOICE'
  GROUP BY i.id
) AS agg
WHERE inv.id = agg.id
  AND inv.credited_amount IS DISTINCT FROM agg.total;

UPDATE purchase_documents AS bill
SET credited_amount = agg.total
FROM (
  SELECT b.id,
         COALESCE(
           SUM(dn.grand_total) FILTER (
             WHERE dn.doc_type = 'DEBIT_NOTE' AND dn.status = 'POSTED'
           ),
           0
         ) AS total
  FROM purchase_documents b
  LEFT JOIN purchase_documents dn
    ON dn.source_document_id = b.id
   AND dn.company_id = b.company_id
  WHERE b.doc_type = 'BILL'
  GROUP BY b.id
) AS agg
WHERE bill.id = agg.id
  AND bill.credited_amount IS DISTINCT FROM agg.total;
