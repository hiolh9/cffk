-- Add a separate proprietor equity control account. Personal payments can
-- now be classified either as a repayable Owner Current advance or as a
-- permanent capital contribution without creating a bank movement.
INSERT OR IGNORE INTO acctAccount
  (accountId, accountType, accountName, currency, openingBalanceMyr, isSystem, isActive, createdAt, updatedAt)
VALUES
  ('SYS-OWNER-CAPITAL', 'OWNER_CAPITAL', 'Owner Capital — Proprietor Equity', 'MYR', 0, 1, 1, unixepoch() * 1000, unixepoch() * 1000);
--> statement-breakpoint
-- Historical Capital_Injection entries were incorrectly credited to Owner
-- Current. Reclassify their credit line to equity; the bank debit remains intact.
UPDATE acctJournalLine
SET accountId = 'SYS-OWNER-CAPITAL',
    memo = COALESCE(memo, 'Owner capital introduced to business')
WHERE accountId = 'SYS-OWNER-CURRENT'
  AND creditMyr > 0
  AND entryId IN (
    SELECT journalEntryId
    FROM acctGeneralLedger
    WHERE type = 'Capital_Injection'
      AND journalEntryId IS NOT NULL
  );
