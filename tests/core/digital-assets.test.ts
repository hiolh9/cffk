import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import {
  createDigitalAssetAccount,
  createDigitalAssetEvent,
  consumeDigitalAssetFifoLots,
  formatDigitalAssetQuantity,
  parseDigitalAssetQuantity,
} from "../../server/accounting/digital-assets";
import { ensureSystemAccount } from "../../server/accounting/accounts";
import { createTestDatabase } from "../helpers/sqlite-d1";

test("digital asset quantities retain up to 18 decimal places without floating-point conversion", () => {
  const quantity = parseDigitalAssetQuantity("1234.000001234567890123");
  assert.equal(formatDigitalAssetQuantity(quantity), "1234.000001234567890123");
  assert.equal(formatDigitalAssetQuantity(parseDigitalAssetQuantity("0.00000001")), "0.00000001");
  assert.equal(formatDigitalAssetQuantity(parseDigitalAssetQuantity("3")), "3");
});

test("digital asset quantity parser rejects zero, negative, scientific notation and excess precision", () => {
  for (const value of ["0", "-1", "1e-6", "1.1234567890123456789", "1,000", ""]) {
    assert.throws(() => parseDigitalAssetQuantity(value), /DIGITAL_ASSET_QUANTITY_INVALID/);
  }
});

test("digital asset FIFO consumes oldest lots first and preserves remaining cost", () => {
  const lots = [
    { remaining: parseDigitalAssetQuantity("2"), valueCents: 2000n },
    { remaining: parseDigitalAssetQuantity("1"), valueCents: 1200n },
  ];
  const disposedCostCents = consumeDigitalAssetFifoLots(lots, parseDigitalAssetQuantity("2.5"));
  assert.equal(disposedCostCents, 2600);
  assert.equal(formatDigitalAssetQuantity(lots[0]!.remaining), "0");
  assert.equal(lots[0]!.valueCents, 0n);
  assert.equal(formatDigitalAssetQuantity(lots[1]!.remaining), "0.5");
  assert.equal(lots[1]!.valueCents, 600n);
});

test("digital asset FIFO rejects disposals above the available wallet quantity", () => {
  const lots = [{ remaining: parseDigitalAssetQuantity("1"), valueCents: 1000n }];
  assert.throws(
    () => consumeDigitalAssetFifoLots(lots, parseDigitalAssetQuantity("1.000001")),
    /DIGITAL_ASSET_INSUFFICIENT_BALANCE/,
  );
});


function createDigitalAssetTables(sqlite: ReturnType<typeof createTestDatabase>["sqlite"]) {
  sqlite.run(`CREATE TABLE acctAccount (
    accountId TEXT PRIMARY KEY NOT NULL,
    accountType TEXT NOT NULL,
    accountName TEXT NOT NULL,
    providerKey TEXT,
    custodianKey TEXT,
    assetSymbol TEXT,
    network TEXT,
    walletAddress TEXT,
    tokenContractAddress TEXT,
    currency TEXT NOT NULL DEFAULT 'MYR',
    openingBalanceMyr REAL NOT NULL DEFAULT 0,
    openingBalanceDate INTEGER,
    isSystem INTEGER NOT NULL DEFAULT 0,
    isActive INTEGER NOT NULL DEFAULT 1,
    notes TEXT,
    createdAt INTEGER NOT NULL,
    updatedAt INTEGER NOT NULL
  )`);
  sqlite.run(`CREATE TABLE acctJournalEntry (
    entryId TEXT PRIMARY KEY NOT NULL,
    entryDate INTEGER NOT NULL,
    sourceType TEXT NOT NULL,
    sourceId TEXT NOT NULL,
    description TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    createdBy TEXT
  )`);
  sqlite.run("CREATE UNIQUE INDEX acctJournalEntry_source_unique ON acctJournalEntry(sourceType, sourceId)");
  sqlite.run(`CREATE TABLE acctJournalLine (
    lineId INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    entryId TEXT NOT NULL REFERENCES acctJournalEntry(entryId) ON DELETE CASCADE,
    accountId TEXT NOT NULL REFERENCES acctAccount(accountId) ON DELETE RESTRICT,
    debitMyr REAL NOT NULL DEFAULT 0,
    creditMyr REAL NOT NULL DEFAULT 0,
    memo TEXT,
    CHECK ((debitMyr > 0 AND creditMyr = 0) OR (creditMyr > 0 AND debitMyr = 0))
  )`);
  sqlite.run(`CREATE TABLE acctDigitalAssetEvent (
    eventId TEXT PRIMARY KEY NOT NULL,
    eventDate INTEGER NOT NULL,
    eventType TEXT NOT NULL,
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
  )`);
  sqlite.run(`CREATE TABLE acctDigitalAssetMovement (
    movementId INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    eventId TEXT NOT NULL REFERENCES acctDigitalAssetEvent(eventId) ON DELETE RESTRICT,
    accountId TEXT NOT NULL REFERENCES acctAccount(accountId) ON DELETE RESTRICT,
    assetSymbol TEXT NOT NULL,
    network TEXT NOT NULL,
    direction TEXT NOT NULL,
    quantity TEXT NOT NULL,
    bookValueMyr REAL NOT NULL,
    createdAt INTEGER NOT NULL
  )`);
}

test("Paymegate digital asset accounts default to Turnkey custody without conflating the channel", async () => {
  const { database, sqlite, close } = createTestDatabase();
  try {
    createDigitalAssetTables(sqlite);
    const account = await createDigitalAssetAccount(database, {
      accountName: "Sparkpay Turnkey Base USDC",
      providerKey: "PAYMEGATE",
      assetSymbol: "USDC",
      network: "BASE",
      walletAddress: "0x1111111111111111111111111111111111111111",
      tokenContractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    });
    assert.equal(account.providerKey, "PAYMEGATE");
    assert.equal(account.custodianKey, "TURNKEY");
    const row = sqlite.query(
      "SELECT providerKey, custodianKey, assetSymbol, network, walletAddress, tokenContractAddress FROM acctAccount WHERE accountId = ?",
    ).get(account.accountId) as Record<string, string>;
    assert.deepEqual(row, {
      providerKey: "PAYMEGATE",
      custodianKey: "TURNKEY",
      assetSymbol: "USDC",
      network: "BASE",
      walletAddress: "0x1111111111111111111111111111111111111111",
      tokenContractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    });
  } finally {
    close();
  }
});

test("digital asset wallet opening, cross-network transfer and token exchange post balanced MYR journals", async () => {
  const { database, sqlite, close } = createTestDatabase();
  try {
    createDigitalAssetTables(sqlite);
    const ownerCurrentId = await ensureSystemAccount(database, "SYS-OWNER-CURRENT");
    const evmUsdt = await createDigitalAssetAccount(database, {
      accountName: "MetaMask USDT",
      providerKey: "METAMASK",
      assetSymbol: "USDT",
      network: "ETHEREUM",
    });
    const tronUsdt = await createDigitalAssetAccount(database, {
      accountName: "TronLink USDT",
      providerKey: "TRONLINK",
      assetSymbol: "USDT",
      network: "TRON",
    });
    const baseUsdc = await createDigitalAssetAccount(database, {
      accountName: "MetaMask USDC",
      providerKey: "METAMASK",
      assetSymbol: "USDC",
      network: "BASE",
    });

    await createDigitalAssetEvent(database, {
      eventDate: new Date("2026-12-01T01:00:00.000Z"),
      eventType: "OPENING_BALANCE",
      destinationAccountId: evmUsdt.accountId,
      counterAccountId: ownerCurrentId,
      quantity: "10",
      outputValueMyr: 47.2,
      externalRef: "OPENING-METAMASK-USDT",
    });
    const transfer = await createDigitalAssetEvent(database, {
      eventDate: new Date("2026-12-01T02:00:00.000Z"),
      eventType: "TRANSFER",
      sourceAccountId: evmUsdt.accountId,
      destinationAccountId: tronUsdt.accountId,
      quantity: "2",
      externalRef: "BRIDGE-TX-1",
      txHash: "0xbridge-test-1",
    });
    assert.equal(transfer.inputCostMyr, 9.44);
    assert.equal(transfer.realisedGainLossMyr, 0);

    const exchange = await createDigitalAssetEvent(database, {
      eventDate: new Date("2026-12-01T03:00:00.000Z"),
      eventType: "EXCHANGE",
      sourceAccountId: tronUsdt.accountId,
      destinationAccountId: baseUsdc.accountId,
      quantity: "1",
      outputQuantity: "0.998",
      outputValueMyr: 4.6,
      externalRef: "SWAP-TX-1",
      txHash: "0xswap-test-1",
      exchangeRateSource: "Mock exchange receipt",
    });
    assert.equal(exchange.inputCostMyr, 4.72);
    assert.equal(exchange.realisedGainLossMyr, -0.12);

    const accounts = sqlite.query(
      "SELECT accountId, assetSymbol, network, direction, quantity, bookValueMyr FROM acctDigitalAssetMovement ORDER BY movementId",
    ).all() as Array<{ accountId: string; assetSymbol: string; network: string; direction: string; quantity: string; bookValueMyr: number }>;
    assert.deepEqual(
      accounts.map((row) => [row.accountId, row.assetSymbol, row.network, row.direction, row.quantity]),
      [
        [evmUsdt.accountId, "USDT", "ETHEREUM", "IN", "10"],
        [evmUsdt.accountId, "USDT", "ETHEREUM", "OUT", "2"],
        [tronUsdt.accountId, "USDT", "TRON", "IN", "2"],
        [tronUsdt.accountId, "USDT", "TRON", "OUT", "1"],
        [baseUsdc.accountId, "USDC", "BASE", "IN", "0.998"],
      ],
    );

    const journals = sqlite.query(
      "SELECT e.entryId, SUM(l.debitMyr) AS debit, SUM(l.creditMyr) AS credit FROM acctJournalEntry e JOIN acctJournalLine l ON l.entryId = e.entryId GROUP BY e.entryId ORDER BY e.entryDate",
    ).all() as Array<{ entryId: string; debit: number; credit: number }>;
    assert.equal(journals.length, 3);
    for (const journal of journals) assert.ok(Math.abs(journal.debit - journal.credit) < 0.009);

    const lots = await (await import("../../server/accounting/digital-assets")).listDigitalAssetLedger(database);
    const balances = new Map(lots.accounts.map((account) => [account.accountId, account.balanceQuantity]));
    assert.equal(balances.get(evmUsdt.accountId), "8");
    assert.equal(balances.get(tronUsdt.accountId), "1");
    assert.equal(balances.get(baseUsdc.accountId), "0.998");

    const storedExchange = sqlite.query(
      "SELECT inputCostMyr, outputValueMyr, realisedGainLossMyr FROM acctDigitalAssetEvent WHERE externalRef = 'SWAP-TX-1'",
    ).get() as { inputCostMyr: number; outputValueMyr: number; realisedGainLossMyr: number };
    assert.deepEqual(storedExchange, { inputCostMyr: 4.72, outputValueMyr: 4.6, realisedGainLossMyr: -0.12 });
  } finally {
    close();
  }
});


test("confirmed MooGold crypto top-up posts one MYR supplier prepayment GL row and a balanced journal", async () => {
  const { database, sqlite, close } = createTestDatabase();
  try {
    createDigitalAssetTables(sqlite);
    sqlite.run(`CREATE TABLE acctGeneralLedger (
      entryId TEXT PRIMARY KEY NOT NULL,
      entryDate INTEGER NOT NULL,
      type TEXT NOT NULL,
      description TEXT NOT NULL,
      journalEntryId TEXT,
      amountMyr REAL NOT NULL,
      isTaxDeductible INTEGER NOT NULL DEFAULT 0,
      createdAt INTEGER NOT NULL,
      createdBy TEXT,
      updatedAt INTEGER NOT NULL
    )`);
    const ownerCurrentId = await ensureSystemAccount(database, "SYS-OWNER-CURRENT");
    const wallet = await createDigitalAssetAccount(database, {
      accountName: "MetaMask USDT",
      providerKey: "METAMASK",
      assetSymbol: "USDT",
      network: "TRON",
    });
    await createDigitalAssetEvent(database, {
      eventDate: new Date("2026-12-01T01:00:00.000Z"),
      eventType: "OPENING_BALANCE",
      destinationAccountId: wallet.accountId,
      counterAccountId: ownerCurrentId,
      quantity: "100",
      outputValueMyr: 400,
      externalRef: "MOO-TOPUP-OPENING",
    });

    await assert.rejects(
      () => createDigitalAssetEvent(database, {
        eventDate: new Date("2026-12-01T02:00:00.000Z"),
        eventType: "SUPPLIER_TOPUP",
        sourceAccountId: wallet.accountId,
        quantity: "10",
        outputValueMyr: 42,
        supplierKey: "moogold",
        supplierReference: "3914381",
      }),
      /DIGITAL_ASSET_SUPPLIER_TX_HASH_REQUIRED/,
    );

    const result = await createDigitalAssetEvent(database, {
      eventDate: new Date("2026-12-01T02:00:00.000Z"),
      eventType: "SUPPLIER_TOPUP",
      sourceAccountId: wallet.accountId,
      quantity: "10",
      outputValueMyr: 42,
      supplierKey: "moogold",
      supplierReference: "3914381",
      txHash: "tron-tx-moogold-3914381",
      externalRef: "3914381",
      exchangeRateSource: "Verified MooGold reload receipt",
      evidenceRef: "receipt://moogold/3914381",
    });

    assert.equal(result.inputCostMyr, 40);
    assert.equal(result.realisedGainLossMyr, 2);
    const gl = sqlite.query(
      "SELECT type, amountMyr, description, journalEntryId FROM acctGeneralLedger WHERE type = 'Prepayment'",
    ).all() as Array<{ type: string; amountMyr: number; description: string; journalEntryId: string }>;
    assert.equal(gl.length, 1);
    assert.equal(gl[0]?.amountMyr, -42);
    assert.ok(gl[0]?.description.includes("[supplier:moogold]"));
    assert.ok(gl[0]?.description.includes("[crypto-topup]"));
    assert.equal(gl[0]?.journalEntryId, result.journalEntryId);

    const journal = sqlite.query(
      "SELECT SUM(debitMyr) AS debit, SUM(creditMyr) AS credit FROM acctJournalLine WHERE entryId = ?",
    ).get(result.journalEntryId) as { debit: number; credit: number };
    assert.ok(Math.abs(journal.debit - journal.credit) < 0.009);

    const stored = sqlite.query(
      "SELECT supplierKey, supplierReference, outputValueMyr FROM acctDigitalAssetEvent WHERE eventId = ?",
    ).get(result.eventId) as { supplierKey: string; supplierReference: string; outputValueMyr: number };
    assert.deepEqual(stored, { supplierKey: "moogold", supplierReference: "3914381", outputValueMyr: 42 });

    await assert.rejects(
      () => createDigitalAssetEvent(database, {
        eventDate: new Date("2026-12-01T03:00:00.000Z"),
        eventType: "SUPPLIER_TOPUP",
        sourceAccountId: wallet.accountId,
        quantity: "1",
        outputValueMyr: 4.2,
        supplierKey: "moogold",
        supplierReference: "different-reference",
        txHash: "tron-tx-moogold-3914381",
      }),
      /DIGITAL_ASSET_EVENT_ALREADY_RECORDED/,
    );
    await assert.rejects(
      () => createDigitalAssetEvent(database, {
        eventDate: new Date("2026-12-01T03:00:00.000Z"),
        eventType: "SUPPLIER_TOPUP",
        sourceAccountId: wallet.accountId,
        quantity: "1",
        outputValueMyr: 4.2,
        supplierKey: "moogold",
        supplierReference: "3914381",
        txHash: "another-tron-tx",
      }),
      /DIGITAL_ASSET_EVENT_ALREADY_RECORDED/,
    );
  } finally {
    close();
  }
});


test("SideShift Base USDC supplier top-up consumes USDC FIFO cost and posts MYR MooGold prepayment", async () => {
  const { database, sqlite, close } = createTestDatabase();
  try {
    createDigitalAssetTables(sqlite);
    sqlite.run(`CREATE TABLE acctGeneralLedger (
      entryId TEXT PRIMARY KEY NOT NULL,
      entryDate INTEGER NOT NULL,
      type TEXT NOT NULL,
      description TEXT NOT NULL,
      journalEntryId TEXT,
      amountMyr REAL NOT NULL,
      isTaxDeductible INTEGER NOT NULL DEFAULT 0,
      createdAt INTEGER NOT NULL,
      createdBy TEXT,
      updatedAt INTEGER NOT NULL
    )`);
    const ownerCurrentId = await ensureSystemAccount(database, "SYS-OWNER-CURRENT");
    const baseUsdc = await createDigitalAssetAccount(database, {
      accountName: "Paymegate Base USDC",
      providerKey: "PAYMEGATE",
      assetSymbol: "USDC",
      network: "BASE",
      walletAddress: "0x1111111111111111111111111111111111111111",
    });
    await createDigitalAssetEvent(database, {
      eventDate: new Date("2026-12-01T01:00:00.000Z"),
      eventType: "OPENING_BALANCE",
      destinationAccountId: baseUsdc.accountId,
      counterAccountId: ownerCurrentId,
      quantity: "10",
      outputValueMyr: 40,
      externalRef: "PAYMEGATE-USDC-OPENING",
    });

    const result = await createDigitalAssetEvent(database, {
      eventDate: new Date("2026-12-01T02:00:00.000Z"),
      eventType: "SUPPLIER_TOPUP",
      sourceAccountId: baseUsdc.accountId,
      quantity: "2.5",
      outputQuantity: "2.45",
      outputAssetSymbol: "USDT",
      outputNetwork: "TRON",
      outputValueMyr: 9.8,
      supplierKey: "moogold",
      supplierReference: "MOOGOLD-RELOAD-991",
      externalRef: "SIDESHIFT-991",
      txHash: "0xbase-deposit-hash-991",
      counterpartyAddress: "0x2222222222222222222222222222222222222222",
      evidenceRef: "tron-settle-hash-991",
      exchangeRateSource: "MooGold balance before/after reconciliation",
      notes: "SideShift USDC/Base to USDT/Tron reload",
    });

    assert.equal(result.inputCostMyr, 10);
    assert.equal(result.outputValueMyr, 9.8);
    assert.equal(result.realisedGainLossMyr, -0.2);

    const savedEvent = sqlite.query(
      "SELECT assetSymbol, network, quantity, outputAssetSymbol, outputNetwork, outputQuantity, supplierReference FROM acctDigitalAssetEvent WHERE eventId = ?",
    ).get(result.eventId) as Record<string, string>;
    assert.deepEqual(savedEvent, {
      assetSymbol: "USDC",
      network: "BASE",
      quantity: "2.5",
      outputAssetSymbol: "USDT",
      outputNetwork: "TRON",
      outputQuantity: "2.45",
      supplierReference: "MOOGOLD-RELOAD-991",
    });

    const gl = sqlite.query(
      "SELECT type, amountMyr, description, journalEntryId FROM acctGeneralLedger WHERE type = 'Prepayment'",
    ).all() as Array<{ type: string; amountMyr: number; description: string; journalEntryId: string }>;
    assert.equal(gl.length, 1);
    assert.equal(gl[0]?.amountMyr, -9.8);
    assert.ok(gl[0]?.description.includes("[supplier:moogold]"));
    assert.ok(gl[0]?.description.includes("[crypto-topup]"));
    assert.equal(gl[0]?.journalEntryId, result.journalEntryId);

    const journal = sqlite.query(
      "SELECT SUM(debitMyr) AS debit, SUM(creditMyr) AS credit FROM acctJournalLine WHERE entryId = ?",
    ).get(result.journalEntryId) as { debit: number; credit: number };
    assert.ok(Math.abs(journal.debit - journal.credit) < 0.009);

    const ledger = await (await import("../../server/accounting/digital-assets")).listDigitalAssetLedger(database);
    const wallet = ledger.accounts.find((account) => account.accountId === baseUsdc.accountId);
    assert.equal(wallet?.balanceQuantity, "7.5");
  } finally {
    close();
  }
});


test("multi-chain EVM asset can be exchanged by SideShift into a MooGold USDT-TRC20 supplier prepayment", async () => {
  const { database, sqlite, close } = createTestDatabase();
  try {
    createDigitalAssetTables(sqlite);
    sqlite.run(`CREATE TABLE acctGeneralLedger (
      entryId TEXT PRIMARY KEY NOT NULL,
      entryDate INTEGER NOT NULL,
      type TEXT NOT NULL,
      description TEXT NOT NULL,
      journalEntryId TEXT,
      amountMyr REAL NOT NULL,
      isTaxDeductible INTEGER NOT NULL DEFAULT 0,
      createdAt INTEGER NOT NULL,
      createdBy TEXT,
      updatedAt INTEGER NOT NULL
    )`);
    const ownerCurrentId = await ensureSystemAccount(database, "SYS-OWNER-CURRENT");
    const bscUsdt = await createDigitalAssetAccount(database, {
      accountName: "Paymegate BSC USDT",
      providerKey: "PAYMEGATE",
      assetSymbol: "USDT",
      network: "BSC",
      walletAddress: "0x1111111111111111111111111111111111111111",
      tokenContractAddress: "0x55d398326f99059ff775485246999027b3197955",
    });
    await createDigitalAssetEvent(database, {
      eventDate: new Date("2026-12-01T01:00:00.000Z"),
      eventType: "OPENING_BALANCE",
      destinationAccountId: bscUsdt.accountId,
      counterAccountId: ownerCurrentId,
      quantity: "100",
      outputValueMyr: 420,
      externalRef: "PAYMEGATE-BSC-USDT-OPENING",
    });

    const result = await createDigitalAssetEvent(database, {
      eventDate: new Date("2026-12-01T02:00:00.000Z"),
      eventType: "SUPPLIER_TOPUP",
      sourceAccountId: bscUsdt.accountId,
      quantity: "25.5",
      outputQuantity: "24.80",
      outputAssetSymbol: "USDT",
      outputNetwork: "TRON",
      outputValueMyr: 103.90,
      supplierKey: "moogold",
      supplierReference: "MOOGOLD-RELOAD-BSC-1",
      externalRef: "SIDESHIFT-BSC-1",
      txHash: "0xbsc-wallet-transfer-hash-1",
      counterpartyAddress: "0x2222222222222222222222222222222222222222",
      evidenceRef: "tron-settle-hash-1",
      exchangeRateSource: "MooGold supplier balance before/after",
      notes: "SideShift BSC USDT → USDT TRON MooGold reload",
    });

    assert.equal(result.inputCostMyr, 107.1);
    assert.equal(result.outputValueMyr, 103.9);
    assert.equal(result.realisedGainLossMyr, -3.2);

    const stored = sqlite.query(
      "SELECT assetSymbol, network, quantity, outputAssetSymbol, outputNetwork, outputQuantity, supplierReference, txHash FROM acctDigitalAssetEvent WHERE eventId = ?",
    ).get(result.eventId) as Record<string, string>;
    assert.deepEqual(stored, {
      assetSymbol: "USDT",
      network: "BSC",
      quantity: "25.5",
      outputAssetSymbol: "USDT",
      outputNetwork: "TRON",
      outputQuantity: "24.8",
      supplierReference: "MOOGOLD-RELOAD-BSC-1",
      txHash: "0xbsc-wallet-transfer-hash-1",
    });

    const gl = sqlite.query(
      "SELECT type, amountMyr, journalEntryId FROM acctGeneralLedger WHERE type = 'Prepayment'",
    ).all() as Array<{ type: string; amountMyr: number; journalEntryId: string }>;
    assert.equal(gl.length, 1);
    assert.equal(gl[0]?.amountMyr, -103.9);
    assert.equal(gl[0]?.journalEntryId, result.journalEntryId);

    const journal = sqlite.query(
      "SELECT SUM(debitMyr) AS debit, SUM(creditMyr) AS credit FROM acctJournalLine WHERE entryId = ?",
    ).get(result.journalEntryId) as { debit: number; credit: number };
    assert.ok(Math.abs(journal.debit - journal.credit) < 0.009);

    const ledger = await (await import("../../server/accounting/digital-assets")).listDigitalAssetLedger(database);
    const wallet = ledger.accounts.find((account) => account.accountId === bscUsdt.accountId);
    assert.equal(wallet?.balanceQuantity, "74.5");
    assert.equal(wallet?.tokenContractAddress, "0x55d398326f99059ff775485246999027b3197955");
  } finally {
    close();
  }
});
