-- Per-network native gas reserve controls and dedicated ledger accounts.
CREATE TABLE sideShiftGasReservePolicy (
  network TEXT PRIMARY KEY NOT NULL,
  gasAssetSymbol TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  minimumReserveQuantity TEXT NOT NULL,
  targetReserveQuantity TEXT NOT NULL,
  maxTopupMyrMinor INTEGER NOT NULL DEFAULT 0,
  maxDailyTopupMyrMinor INTEGER NOT NULL DEFAULT 0,
  cooldownMinutes INTEGER NOT NULL DEFAULT 360,
  maximumGasFeeMyr REAL,
  updatedBy TEXT,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  CHECK (maxTopupMyrMinor >= 0),
  CHECK (maxDailyTopupMyrMinor >= maxTopupMyrMinor),
  CHECK (cooldownMinutes >= 0)
);
--> statement-breakpoint
INSERT OR IGNORE INTO acctAccount
  (accountId, accountType, accountName, providerKey, custodianKey, assetSymbol,
   network, walletAddress, tokenContractAddress, currency, openingBalanceMyr,
   isSystem, isActive, notes, createdAt, updatedAt)
VALUES
  ('GAS-ETH-ETHEREUM','DIGITAL_ASSET','Turnkey Gas — ETH (Ethereum)','PAYMEGATE','TURNKEY','ETH','ETHEREUM','0x708Ace035dC55e2558AfF6C99f49BA68FF235747',NULL,'MYR',0,0,1,'Native gas reserve only; do not seed a balance. Reconcile on-chain deposits and gas fees.',unixepoch()*1000,unixepoch()*1000),
  ('GAS-ETH-BASE','DIGITAL_ASSET','Turnkey Gas — ETH (Base)','PAYMEGATE','TURNKEY','ETH','BASE','0x708Ace035dC55e2558AfF6C99f49BA68FF235747',NULL,'MYR',0,0,1,'Native gas reserve only; do not seed a balance. Reconcile on-chain deposits and gas fees.',unixepoch()*1000,unixepoch()*1000),
  ('GAS-ETH-ARBITRUM','DIGITAL_ASSET','Turnkey Gas — ETH (Arbitrum)','PAYMEGATE','TURNKEY','ETH','ARBITRUM','0x708Ace035dC55e2558AfF6C99f49BA68FF235747',NULL,'MYR',0,0,1,'Native gas reserve only; do not seed a balance. Reconcile on-chain deposits and gas fees.',unixepoch()*1000,unixepoch()*1000),
  ('GAS-ETH-OPTIMISM','DIGITAL_ASSET','Turnkey Gas — ETH (Optimism)','PAYMEGATE','TURNKEY','ETH','OPTIMISM','0x708Ace035dC55e2558AfF6C99F49BA68FF235747',NULL,'MYR',0,0,1,'Native gas reserve only; do not seed a balance. Reconcile on-chain deposits and gas fees.',unixepoch()*1000,unixepoch()*1000),
  ('GAS-POL-POLYGON','DIGITAL_ASSET','Turnkey Gas — POL (Polygon)','PAYMEGATE','TURNKEY','POL','POLYGON','0x708Ace035dC55e2558AfF6C99F49BA68FF235747',NULL,'MYR',0,0,1,'Native gas reserve only; do not seed a balance. Reconcile on-chain deposits and gas fees.',unixepoch()*1000,unixepoch()*1000),
  ('GAS-BNB-BSC','DIGITAL_ASSET','Turnkey Gas — BNB (BSC)','PAYMEGATE','TURNKEY','BNB','BSC','0x708Ace035dC55e2558AfF6C99F49BA68FF235747',NULL,'MYR',0,0,1,'Native gas reserve only; do not seed a balance. Reconcile on-chain deposits and gas fees.',unixepoch()*1000,unixepoch()*1000),
  ('GAS-AVAX-AVALANCHE','DIGITAL_ASSET','Turnkey Gas — AVAX (Avalanche)','PAYMEGATE','TURNKEY','AVAX','AVALANCHE','0x708Ace035dC55e2558AfF6C99F49BA68FF235747',NULL,'MYR',0,0,1,'Native gas reserve only; do not seed a balance. Reconcile on-chain deposits and gas fees.',unixepoch()*1000,unixepoch()*1000);
