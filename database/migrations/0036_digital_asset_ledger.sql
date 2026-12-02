-- Digital asset custody, transfers, disposals and MYR audit trail.
ALTER TABLE acctAccount ADD COLUMN assetSymbol TEXT;
--> statement-breakpoint
ALTER TABLE acctAccount ADD COLUMN network TEXT;
--> statement-breakpoint
ALTER TABLE acctAccount ADD COLUMN walletAddress TEXT;
--> statement-breakpoint
CREATE TABLE acctDigitalAssetEvent (
  eventId TEXT PRIMARY KEY NOT NULL,
  eventDate INTEGER NOT NULL,
  eventType TEXT NOT NULL CHECK (eventType IN ('OPENING_BALANCE','RECEIPT','TRANSFER','EXCHANGE','SALE','SUPPLIER_TOPUP','FIAT_WITHDRAWAL','FEE')),
  sourceAccountId TEXT REFERENCES acctAccount(accountId) ON DELETE RESTRICT,
  destinationAccountId TEXT REFERENCES acctAccount(accountId) ON DELETE RESTRICT,
  counterAccountId TEXT REFERENCES acctAccount(accountId) ON DELETE RESTRICT,
  assetSymbol TEXT NOT NULL,
  network TEXT NOT NULL,
  quantity TEXT NOT NULL,
  outputAssetSymbol TEXT,
  outputNetwork TEXT,
  outputQuantity TEXT,
  outputValueMyr REAL NOT NULL DEFAULT 0,
  counterValueMyr REAL NOT NULL DEFAULT 0,
  inputCostMyr REAL NOT NULL DEFAULT 0,
  realisedGainLossMyr REAL NOT NULL DEFAULT 0,
  supplierKey TEXT,
  supplierReference TEXT,
  externalRef TEXT,
  txHash TEXT,
  counterpartyAddress TEXT,
  exchangeRateSource TEXT,
  evidenceRef TEXT,
  notes TEXT,
  journalEntryId TEXT REFERENCES acctJournalEntry(entryId) ON DELETE RESTRICT,
  createdAt INTEGER NOT NULL,
  createdBy TEXT
);
--> statement-breakpoint
CREATE INDEX acctDigitalAssetEvent_date_idx ON acctDigitalAssetEvent(eventDate);
--> statement-breakpoint
CREATE INDEX acctDigitalAssetEvent_type_date_idx ON acctDigitalAssetEvent(eventType, eventDate);
--> statement-breakpoint
CREATE INDEX acctDigitalAssetEvent_source_idx ON acctDigitalAssetEvent(sourceAccountId, eventDate);
--> statement-breakpoint
CREATE INDEX acctDigitalAssetEvent_destination_idx ON acctDigitalAssetEvent(destinationAccountId, eventDate);
--> statement-breakpoint
CREATE INDEX acctDigitalAssetEvent_txhash_idx ON acctDigitalAssetEvent(txHash);
--> statement-breakpoint
CREATE TABLE acctDigitalAssetMovement (
  movementId INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  eventId TEXT NOT NULL REFERENCES acctDigitalAssetEvent(eventId) ON DELETE RESTRICT,
  accountId TEXT NOT NULL REFERENCES acctAccount(accountId) ON DELETE RESTRICT,
  assetSymbol TEXT NOT NULL,
  network TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('IN','OUT')),
  quantity TEXT NOT NULL,
  bookValueMyr REAL NOT NULL,
  createdAt INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX acctDigitalAssetMovement_account_asset_idx ON acctDigitalAssetMovement(accountId, assetSymbol, network);
--> statement-breakpoint
CREATE INDEX acctDigitalAssetMovement_event_idx ON acctDigitalAssetMovement(eventId);
