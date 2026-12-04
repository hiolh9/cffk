-- Normalize historical owner-funded supplier wallet top-ups into the
-- canonical double-entry ledger. The signed GL rows remain as subledger
-- references, but journalEntryId prevents them being counted a second time.
INSERT OR IGNORE INTO acctAccount
  (accountId, accountType, accountName, currency, openingBalanceMyr, isSystem, isActive, createdAt, updatedAt)
VALUES
  ('SYS-SUPPLIER-PREPAID', 'SUPPLIER_PREPAID', 'Supplier Prepaid Assets', 'MYR', 0, 1, 1, unixepoch() * 1000, unixepoch() * 1000),
  ('SYS-OWNER-CURRENT', 'OWNER_CURRENT', 'Owner Current Account', 'MYR', 0, 1, 1, unixepoch() * 1000, unixepoch() * 1000),
  ('SYS-GATEWAY-FEE', 'GATEWAY_FEE', 'Gateway Fees', 'MYR', 0, 1, 1, unixepoch() * 1000, unixepoch() * 1000);

-- Give each legacy owner-funded top-up a deterministic journal reference.
UPDATE acctGeneralLedger
SET journalEntryId = 'JRN-LEGACY-OWNER-PREPAYMENT-' || entryId,
    updatedAt = unixepoch() * 1000
WHERE type = 'Prepayment_Personal_Advance'
  AND journalEntryId IS NULL;

INSERT OR IGNORE INTO acctJournalEntry
  (entryId, entryDate, sourceType, sourceId, description, createdAt, createdBy)
SELECT
  journalEntryId,
  entryDate,
  'OWNER_FUNDED_SUPPLIER_TOPUP_LEGACY',
  entryId,
  'Legacy owner-funded supplier prepayment — ' || entryId,
  createdAt,
  createdBy
FROM acctGeneralLedger
WHERE type = 'Prepayment_Personal_Advance'
  AND journalEntryId LIKE 'JRN-LEGACY-OWNER-PREPAYMENT-%';

INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo)
SELECT journalEntryId, 'SYS-SUPPLIER-PREPAID', ABS(amountMyr), 0,
       'Historical owner-funded supplier prepayment'
FROM acctGeneralLedger
WHERE type = 'Prepayment_Personal_Advance'
  AND journalEntryId LIKE 'JRN-LEGACY-OWNER-PREPAYMENT-%'
  AND NOT EXISTS (
    SELECT 1 FROM acctJournalLine l
    WHERE l.entryId = acctGeneralLedger.journalEntryId
      AND l.accountId = 'SYS-SUPPLIER-PREPAID'
  );

INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo)
SELECT journalEntryId, 'SYS-OWNER-CURRENT', 0, ABS(amountMyr),
       'Historical owner advance liability'
FROM acctGeneralLedger
WHERE type = 'Prepayment_Personal_Advance'
  AND journalEntryId LIKE 'JRN-LEGACY-OWNER-PREPAYMENT-%'
  AND NOT EXISTS (
    SELECT 1 FROM acctJournalLine l
    WHERE l.entryId = acctGeneralLedger.journalEntryId
      AND l.accountId = 'SYS-OWNER-CURRENT'
  );

-- Top-up processing fees are separate owner advances and receive their own
-- journal, so each acctGeneralLedger row has at most one journal link.
UPDATE acctGeneralLedger
SET journalEntryId = 'JRN-LEGACY-OWNER-PREPAYMENT-FEE-' || entryId,
    updatedAt = unixepoch() * 1000
WHERE type = 'Expense_Personal_Advance'
  AND journalEntryId IS NULL
  AND description LIKE '%[Topup_Processing_Fee]%'
  AND description LIKE '%[funded:owner]%';

INSERT OR IGNORE INTO acctJournalEntry
  (entryId, entryDate, sourceType, sourceId, description, createdAt, createdBy)
SELECT
  journalEntryId,
  entryDate,
  'OWNER_FUNDED_SUPPLIER_TOPUP_FEE_LEGACY',
  entryId,
  'Legacy owner-funded supplier top-up fee — ' || entryId,
  createdAt,
  createdBy
FROM acctGeneralLedger
WHERE type = 'Expense_Personal_Advance'
  AND journalEntryId LIKE 'JRN-LEGACY-OWNER-PREPAYMENT-FEE-%';

INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo)
SELECT journalEntryId, 'SYS-GATEWAY-FEE', ABS(amountMyr), 0,
       'Historical owner-funded supplier top-up processing fee'
FROM acctGeneralLedger
WHERE type = 'Expense_Personal_Advance'
  AND journalEntryId LIKE 'JRN-LEGACY-OWNER-PREPAYMENT-FEE-%'
  AND NOT EXISTS (
    SELECT 1 FROM acctJournalLine l
    WHERE l.entryId = acctGeneralLedger.journalEntryId
      AND l.accountId = 'SYS-GATEWAY-FEE'
  );

INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo)
SELECT journalEntryId, 'SYS-OWNER-CURRENT', 0, ABS(amountMyr),
       'Historical owner advance for processing fee'
FROM acctGeneralLedger
WHERE type = 'Expense_Personal_Advance'
  AND journalEntryId LIKE 'JRN-LEGACY-OWNER-PREPAYMENT-FEE-%'
  AND NOT EXISTS (
    SELECT 1 FROM acctJournalLine l
    WHERE l.entryId = acctGeneralLedger.journalEntryId
      AND l.accountId = 'SYS-OWNER-CURRENT'
  );
