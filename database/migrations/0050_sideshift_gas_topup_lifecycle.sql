-- Durable, idempotent lifecycle records for independent EVM native-gas refills.
CREATE TABLE sideShiftGasTopup (
  topupId TEXT PRIMARY KEY NOT NULL,
  idempotencyKey TEXT NOT NULL,
  network TEXT NOT NULL,
  gasAssetSymbol TEXT NOT NULL,
  gasAccountId TEXT NOT NULL,
  walletAddress TEXT NOT NULL,
  sourceAssetSymbol TEXT NOT NULL,
  sourceTokenContractAddress TEXT NOT NULL,
  sourceAccountId TEXT NOT NULL,
  sourceAmount TEXT NOT NULL,
  sourceDecimals INTEGER NOT NULL,
  expectedGasAmount TEXT NOT NULL,
  expectedGasDecimals INTEGER NOT NULL DEFAULT 18,
  maximumSourceCostMyrMinor INTEGER NOT NULL,
  quotedSourceCostMyrMinor INTEGER,
  quoteId TEXT,
  quoteExpiresAt INTEGER,
  shiftId TEXT,
  depositAddress TEXT,
  depositAmount TEXT,
  sourceTxHash TEXT,
  sourceTxNonce TEXT,
  sourceTxBlockNumber INTEGER,
  settlementTxHash TEXT,
  destinationBalanceBefore TEXT,
  destinationBalanceAfter TEXT,
  observedGasAmount TEXT,
  ledgerEventId TEXT,
  status TEXT NOT NULL DEFAULT 'PLANNED'
    CHECK (status IN ('PLANNED','QUOTED','SIGNING','BROADCAST','SOURCE_CONFIRMED','SETTLING','SETTLED','RECONCILING','COMPLETED','PAUSED_MANUAL_REVIEW','FAILED','EXPIRED')),
  failureCode TEXT,
  operatorNote TEXT,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  completedAt INTEGER,
  CHECK (sourceDecimals BETWEEN 0 AND 36),
  CHECK (expectedGasDecimals BETWEEN 0 AND 36),
  CHECK (maximumSourceCostMyrMinor > 0),
  CHECK (quotedSourceCostMyrMinor IS NULL OR quotedSourceCostMyrMinor >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX sideShiftGasTopup_idempotency_unique ON sideShiftGasTopup(idempotencyKey);
--> statement-breakpoint
CREATE UNIQUE INDEX sideShiftGasTopup_shift_unique ON sideShiftGasTopup(shiftId) WHERE shiftId IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX sideShiftGasTopup_source_tx_unique ON sideShiftGasTopup(network, sourceTxHash) WHERE sourceTxHash IS NOT NULL;
--> statement-breakpoint
CREATE INDEX sideShiftGasTopup_network_status_idx ON sideShiftGasTopup(network, status, createdAt);
--> statement-breakpoint
CREATE INDEX sideShiftGasTopup_created_idx ON sideShiftGasTopup(createdAt, status);
