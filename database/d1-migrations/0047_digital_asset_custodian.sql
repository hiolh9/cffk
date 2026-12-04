-- Separate the wallet/key custodian from the payment channel that sourced an asset.
ALTER TABLE acctAccount ADD COLUMN custodianKey TEXT;
--> statement-breakpoint
UPDATE acctAccount
SET custodianKey = CASE
  WHEN providerKey = 'PAYMEGATE' THEN 'TURNKEY'
  WHEN providerKey IN ('METAMASK', 'TRONLINK', 'LUNO', 'MOOGOLD', 'OTHER') THEN providerKey
  ELSE 'OTHER'
END
WHERE accountType = 'DIGITAL_ASSET'
  AND custodianKey IS NULL;
