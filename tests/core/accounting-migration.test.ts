// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

describe("accounting accounts migration", () => {
  test("adds account, balanced journal, purchase and settlement account tables", () => {
    const sqlite = new Database(":memory:");
    sqlite.run("PRAGMA foreign_keys = ON");
    sqlite.run(`
      CREATE TABLE "order" (
        id integer PRIMARY KEY AUTOINCREMENT,
        orderNo text NOT NULL
      )
    `);
    sqlite.run(`
      CREATE TABLE acctGeneralLedger (
        entryId text PRIMARY KEY,
        entryDate integer NOT NULL,
        type text NOT NULL,
        description text NOT NULL,
        amountMyr real NOT NULL,
        isTaxDeductible integer NOT NULL DEFAULT 0,
        createdAt integer NOT NULL,
        createdBy text,
        updatedAt integer NOT NULL
      )
    `);
    sqlite.run(`
      CREATE TABLE acctSettlement (
        settlementId text PRIMARY KEY NOT NULL,
        settlementDate integer NOT NULL,
        grossOrdersMyrTotal real NOT NULL DEFAULT 0,
        gatewayFeeMyr real NOT NULL DEFAULT 0,
        bankReceivedMyr real NOT NULL,
        realisedFxGainLoss real NOT NULL DEFAULT 0,
        notes text,
        createdAt integer NOT NULL,
        updatedAt integer NOT NULL
      )
    `);

    const path = fileURLToPath(new URL("../../database/migrations/0031_accounting_accounts_journals.sql", import.meta.url));
    sqlite.exec(readFileSync(path, "utf8"));

    const now = Date.now();
    sqlite.query("INSERT INTO acctAccount (accountId, accountType, accountName, providerKey, currency, createdAt, updatedAt) VALUES ('GW-FIUU', 'GATEWAY_CLEARING', 'Fiuu Clearing', 'FIUU', 'MYR', ?, ?)").run(now, now);
    sqlite.query("INSERT INTO acctAccount (accountId, accountType, accountName, currency, createdAt, updatedAt) VALUES ('BANK-MBB', 'BANK', 'Maybank Business', 'MYR', ?, ?)").run(now, now);
    expect(() => sqlite.query("INSERT INTO acctAccount (accountId, accountType, accountName, providerKey, currency, createdAt, updatedAt) VALUES ('GW-FIUU-2', 'GATEWAY_CLEARING', 'Fiuu Duplicate', 'FIUU', 'MYR', ?, ?)").run(now, now)).toThrow();
    sqlite.query('INSERT INTO "order" (orderNo, depositBankAccountId) VALUES (?, ?)').run("ORD-1", "BANK-MBB");
    sqlite.query("INSERT INTO acctAccount (accountId, accountType, accountName, currency, createdAt, updatedAt) VALUES ('SYS-COGS', 'COGS', 'Cost of Goods Sold', 'MYR', ?, ?)").run(now, now);
    sqlite.query("INSERT INTO acctJournalEntry (entryId, entryDate, sourceType, sourceId, description, createdAt) VALUES ('JRN-GL-1', ?, 'GENERAL_LEDGER', 'GL-1', 'Test', ?)").run(now, now);
    sqlite.query("INSERT INTO acctGeneralLedger (entryId, entryDate, type, description, bankAccountId, journalEntryId, amountMyr, isTaxDeductible, createdAt, updatedAt) VALUES ('GL-1', ?, 'Expense', 'Test expense', 'BANK-MBB', 'JRN-GL-1', -1, 1, ?, ?)").run(now, now, now);
    sqlite.query("INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr) VALUES ('JRN-GL-1', 'SYS-COGS', 1, 0)").run();
    sqlite.query("INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr) VALUES ('JRN-GL-1', 'BANK-MBB', 0, 1)").run();
    sqlite.query("INSERT INTO acctSettlement (settlementId, settlementDate, bankReceivedMyr, createdAt, updatedAt, gatewayAccountId, bankAccountId, payoutReference) VALUES ('SET-1', ?, 98.5, ?, ?, 'GW-FIUU', 'BANK-MBB', 'PAYOUT-1')").run(now, now, now);

    sqlite.query("INSERT INTO acctJournalEntry (entryId, entryDate, sourceType, sourceId, description, createdAt) VALUES ('JRN-1', ?, 'GATEWAY_PAYOUT', 'SET-1', 'Payout', ?)").run(now, now);
    sqlite.query("INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr) VALUES ('JRN-1', 'BANK-MBB', 98.5, 0)").run();
    sqlite.query("INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr) VALUES ('JRN-1', 'GW-FIUU', 0, 98.5)").run();

    sqlite.query("INSERT INTO acctPersonalPurchase (purchaseId, sourceOrderPk, orderNo, supplierName, supplierOrderRef, purchaseDate, currency, originalAmount, amountMyr, paidBy, createdAt, updatedAt) VALUES ('PUR-LEGACY', 8, 'INV-8', 'Taobao', 'TB-LEGACY', ?, 'CNY', 50, 32.5, 'OWNER', ?, ?)").run(now, now, now);
    const purchaseFeeMigrationPath = fileURLToPath(new URL("../../database/migrations/0033_personal_purchase_myr_fee.sql", import.meta.url));
    sqlite.exec(readFileSync(purchaseFeeMigrationPath, "utf8"));
    expect(sqlite.query("SELECT paymentFeeMyr FROM acctPersonalPurchase WHERE purchaseId = 'PUR-LEGACY'").get()).toEqual({ paymentFeeMyr: 0 });

    sqlite.query("INSERT INTO acctPersonalPurchase (purchaseId, sourceOrderPk, orderNo, supplierName, supplierOrderRef, purchaseDate, currency, originalAmount, amountMyr, paidBy, createdAt, updatedAt) VALUES ('PUR-1', 10, 'INV-10', 'Taobao', 'TB-ORDER-1', ?, 'CNY', 50, 32.5, 'OWNER', ?, ?)").run(now, now, now);
    expect(() => sqlite.query("INSERT INTO acctPersonalPurchase (purchaseId, sourceOrderPk, orderNo, supplierName, supplierOrderRef, purchaseDate, currency, originalAmount, amountMyr, paidBy, createdAt, updatedAt) VALUES ('PUR-2', 11, 'INV-11', 'Taobao', 'TB-ORDER-1', ?, 'CNY', 50, 32.5, 'OWNER', ?, ?)").run(now, now, now)).toThrow();

    expect(() => sqlite.query("INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr) VALUES ('JRN-1', 'BANK-MBB', 1, 1)").run()).toThrow();
    expect(sqlite.query("SELECT gatewayAccountId, bankAccountId, payoutReference FROM acctSettlement WHERE settlementId = 'SET-1'").get()).toEqual({
      gatewayAccountId: "GW-FIUU",
      bankAccountId: "BANK-MBB",
      payoutReference: "PAYOUT-1",
    });
    expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
    sqlite.close();
  });
});
