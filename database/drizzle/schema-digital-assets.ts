import { sql } from "drizzle-orm";
import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { acctAccount, acctJournalEntry } from "./schema-settlement";

export type DigitalAssetEventType =
  | "OPENING_BALANCE"
  | "RECEIPT"
  | "TRANSFER"
  | "EXCHANGE"
  | "SALE"
  | "SUPPLIER_TOPUP"
  | "FIAT_WITHDRAWAL"
  | "FEE";

export const acctDigitalAssetEvent = sqliteTable(
  "acctDigitalAssetEvent",
  {
    eventId: text("eventId").primaryKey(),
    eventDate: integer("eventDate", { mode: "timestamp_ms" }).notNull(),
    eventType: text("eventType", {
      enum: ["OPENING_BALANCE", "RECEIPT", "TRANSFER", "EXCHANGE", "SALE", "SUPPLIER_TOPUP", "FIAT_WITHDRAWAL", "FEE"],
    }).notNull(),
    sourceAccountId: text("sourceAccountId").references(() => acctAccount.accountId, { onDelete: "restrict" }),
    destinationAccountId: text("destinationAccountId").references(() => acctAccount.accountId, { onDelete: "restrict" }),
    counterAccountId: text("counterAccountId").references(() => acctAccount.accountId, { onDelete: "restrict" }),
    assetSymbol: text("assetSymbol").notNull(),
    network: text("network").notNull(),
    quantity: text("quantity").notNull(),
    outputAssetSymbol: text("outputAssetSymbol"),
    outputNetwork: text("outputNetwork"),
    outputQuantity: text("outputQuantity"),
    outputValueMyr: real("outputValueMyr").notNull().default(0),
    counterValueMyr: real("counterValueMyr").notNull().default(0),
    inputCostMyr: real("inputCostMyr").notNull().default(0),
    realisedGainLossMyr: real("realisedGainLossMyr").notNull().default(0),
    supplierKey: text("supplierKey"),
    supplierReference: text("supplierReference"),
    externalRef: text("externalRef"),
    txHash: text("txHash"),
    counterpartyAddress: text("counterpartyAddress"),
    exchangeRateSource: text("exchangeRateSource"),
    evidenceRef: text("evidenceRef"),
    notes: text("notes"),
    journalEntryId: text("journalEntryId").references(() => acctJournalEntry.entryId, { onDelete: "restrict" }),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    createdBy: text("createdBy"),
  },
  (table) => [
    index("acctDigitalAssetEvent_date_idx").on(table.eventDate),
    index("acctDigitalAssetEvent_type_date_idx").on(table.eventType, table.eventDate),
    index("acctDigitalAssetEvent_source_idx").on(table.sourceAccountId, table.eventDate),
    index("acctDigitalAssetEvent_destination_idx").on(table.destinationAccountId, table.eventDate),
    index("acctDigitalAssetEvent_txhash_idx").on(table.txHash),
    uniqueIndex("acctDigitalAssetEvent_paymegate_fee_unique").on(table.externalRef)
      .where(sql.raw("eventType = char(70,69,69) AND substr(externalRef, 1, 14) = char(80,65,89,77,69,71,65,84,69,95,70,69,69,58)")),
    uniqueIndex("acctDigitalAssetEvent_paymegate_fee_unique").on(table.externalRef)
      .where(sql.raw("eventType = char(70,69,69) AND substr(externalRef, 1, 14) = char(80,65,89,77,69,71,65,84,69,95,70,69,69,58)")),
  ],
);

export const acctDigitalAssetMovement = sqliteTable(
  "acctDigitalAssetMovement",
  {
    movementId: integer("movementId").primaryKey({ autoIncrement: true }),
    eventId: text("eventId").notNull().references(() => acctDigitalAssetEvent.eventId, { onDelete: "restrict" }),
    accountId: text("accountId").notNull().references(() => acctAccount.accountId, { onDelete: "restrict" }),
    assetSymbol: text("assetSymbol").notNull(),
    network: text("network").notNull(),
    direction: text("direction", { enum: ["IN", "OUT"] }).notNull(),
    quantity: text("quantity").notNull(),
    bookValueMyr: real("bookValueMyr").notNull(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("acctDigitalAssetMovement_account_asset_idx").on(table.accountId, table.assetSymbol, table.network),
    index("acctDigitalAssetMovement_event_idx").on(table.eventId),
  ],
);
