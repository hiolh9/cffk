-- Migrate the legacy singleton invoice sequence to a year-keyed sequence row.
-- This preserves the next number already reached by existing manual invoices.
UPDATE "invoiceSequence"
SET "id" = "year"
WHERE "id" = 1
  AND "year" >= 2000
  AND NOT EXISTS (
    SELECT 1 FROM "invoiceSequence" existing
    WHERE existing."id" = "invoiceSequence"."year"
  );
