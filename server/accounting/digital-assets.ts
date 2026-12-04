import { and, asc, desc, eq, gte, lt, or } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { acctAccount } from "@/database/drizzle/schema-settlement";
import { acctDigitalAssetEvent, acctDigitalAssetMovement, type DigitalAssetEventType } from "@/database/drizzle/schema-digital-assets";
import { ensureSystemAccount, listAccountingAccounts } from "./accounts";

const SCALE = 10n ** 18n;
type AccountRow = typeof acctAccount.$inferSelect;
export type DigitalAssetEventInput = {
  eventDate: Date;
  eventType: DigitalAssetEventType;
  sourceAccountId?: string | null;
  destinationAccountId?: string | null;
  counterAccountId?: string | null;
  quantity: string;
  outputQuantity?: string | null;
  outputAssetSymbol?: string | null;
  outputNetwork?: string | null;
  outputValueMyr?: number;
  counterValueMyr?: number;
  assetSymbol?: string;
  network?: string;
  supplierKey?: string | null;
  supplierReference?: string | null;
  externalRef?: string | null;
  txHash?: string | null;
  counterpartyAddress?: string | null;
  exchangeRateSource?: string | null;
  evidenceRef?: string | null;
  notes?: string | null;
  createdBy?: string | null;
};

function amountCents(value: number) {
  if (!Number.isFinite(value) || value < 0) throw new Error("DIGITAL_ASSET_MYR_VALUE_INVALID");
  return Math.round(value * 100);
}

function fromCents(value: number) {
  return Math.round(value) / 100;
}

export function parseDigitalAssetQuantity(value: string) {
  const text = String(value ?? "").trim();
  const match = /^(\d{1,24})(?:\.(\d{1,18}))?$/.exec(text);
  if (!match) throw new Error("DIGITAL_ASSET_QUANTITY_INVALID");
  const units = BigInt(match[1]!) * SCALE + BigInt((match[2] ?? "").padEnd(18, "0") || "0");
  if (units <= 0n) throw new Error("DIGITAL_ASSET_QUANTITY_INVALID");
  return units;
}

export function formatDigitalAssetQuantity(units: bigint) {
  const whole = units / SCALE;
  const fraction = (units % SCALE).toString().padStart(18, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function validateSymbol(value: string) {
  const normalized = value.trim().toUpperCase();
  if (!/^[A-Z0-9]{2,12}$/.test(normalized)) throw new Error("DIGITAL_ASSET_SYMBOL_INVALID");
  return normalized;
}

function validateNetwork(value: string) {
  const normalized = value.trim().toUpperCase();
  if (!/^[A-Z0-9_-]{2,24}$/.test(normalized)) throw new Error("DIGITAL_ASSET_NETWORK_INVALID");
  return normalized;
}

function assertFiatQuantityPrecision(account: AccountRow, quantity: bigint) {
  if (account.assetSymbol === "MYR" && quantity % (SCALE / 100n) !== 0n) {
    throw new Error("DIGITAL_ASSET_FIAT_PRECISION_INVALID");
  }
}

export async function createDigitalAssetAccount(
  database: D1Database,
  input: { accountName: string; providerKey: string; custodianKey?: string | null; assetSymbol: string; network: string; walletAddress?: string | null; tokenContractAddress?: string | null; notes?: string | null; createdBy?: string | null },
) {
  const accountName = input.accountName.trim();
  const providerKey = input.providerKey.trim().toUpperCase();
  const custodianKey = String(input.custodianKey ?? "").trim().toUpperCase() || (providerKey === "PAYMEGATE" ? "TURNKEY" : providerKey);
  const assetSymbol = validateSymbol(input.assetSymbol);
  const network = validateNetwork(input.network);
  const walletAddress = input.walletAddress?.trim() || null;
  const tokenContractAddress = input.tokenContractAddress?.trim().toLowerCase() || null;
  if (!accountName || accountName.length > 100) throw new Error("DIGITAL_ASSET_ACCOUNT_NAME_INVALID");
  if (!["PAYMEGATE", "METAMASK", "TRONLINK", "LUNO", "MOOGOLD", "OTHER"].includes(providerKey)) throw new Error("DIGITAL_ASSET_PROVIDER_INVALID");
  if (!["TURNKEY", "METAMASK", "TRONLINK", "LUNO", "MOOGOLD", "OTHER"].includes(custodianKey)) throw new Error("DIGITAL_ASSET_CUSTODIAN_INVALID");
  if (walletAddress && walletAddress.length > 200) throw new Error("DIGITAL_ASSET_ADDRESS_INVALID");
  if (tokenContractAddress && !/^0x[0-9a-f]{40}$/.test(tokenContractAddress)) throw new Error("DIGITAL_ASSET_TOKEN_CONTRACT_INVALID");
  if (assetSymbol === "MYR" && network !== "FIAT") throw new Error("DIGITAL_ASSET_FIAT_NETWORK_INVALID");

  const db = createDrizzleDb(database);
  const now = new Date();
  const accountId = `DA-${crypto.randomUUID()}`;
  await db.insert(acctAccount).values({
    accountId,
    accountType: "DIGITAL_ASSET",
    accountName,
    providerKey,
    custodianKey,
    assetSymbol,
    network,
    walletAddress,
    tokenContractAddress,
    currency: "MYR",
    openingBalanceMyr: 0,
    isSystem: false,
    isActive: true,
    notes: input.notes?.trim() || null,
    createdAt: now,
    updatedAt: now,
  });
  return { accountId, accountName, providerKey, custodianKey, assetSymbol, network, walletAddress, tokenContractAddress };
}

async function getDigitalAccount(db: ReturnType<typeof createDrizzleDb>, id: string | null | undefined) {
  if (!id) return null;
  const [account] = await db.select().from(acctAccount)
    .where(and(eq(acctAccount.accountId, id), eq(acctAccount.isActive, true)))
    .limit(1);
  return account ?? null;
}

async function assertGatewayClearingFunds(database: D1Database, accountId: string, amountMyr: number, eventDate: Date) {
  const rows = await listAccountingAccounts(database, new Date(eventDate.getTime() + 1));
  const account = rows.find((row) => row.accountId === accountId && row.accountType === "GATEWAY_CLEARING" && row.isActive);
  if (!account || Number(account.balanceMyr) + 0.009 < amountMyr) {
    throw new Error("DIGITAL_ASSET_GATEWAY_CLEARING_INSUFFICIENT");
  }
}

async function getLastMovementDate(db: ReturnType<typeof createDrizzleDb>, accountId: string) {
  const [row] = await db.select({ eventDate: acctDigitalAssetEvent.eventDate })
    .from(acctDigitalAssetMovement)
    .innerJoin(acctDigitalAssetEvent, eq(acctDigitalAssetEvent.eventId, acctDigitalAssetMovement.eventId))
    .where(eq(acctDigitalAssetMovement.accountId, accountId))
    .orderBy(desc(acctDigitalAssetEvent.eventDate), desc(acctDigitalAssetMovement.movementId))
    .limit(1);
  return row?.eventDate ?? null;
}

export type DigitalAssetFifoLot = { remaining: bigint; valueCents: bigint };

export function consumeDigitalAssetFifoLots(lots: DigitalAssetFifoLot[], wanted: bigint) {
  let remaining = wanted;
  let cost = 0n;
  for (const lot of lots) {
    if (remaining === 0n) break;
    if (lot.remaining <= 0n) continue;
    const take = lot.remaining < remaining ? lot.remaining : remaining;
    const cents = take === lot.remaining
      ? lot.valueCents
      : (lot.valueCents * take + lot.remaining / 2n) / lot.remaining;
    lot.remaining -= take;
    lot.valueCents -= cents;
    remaining -= take;
    cost += cents;
  }
  if (remaining > 0n) throw new Error("DIGITAL_ASSET_INSUFFICIENT_BALANCE");
  return Number(cost);
}

async function consumeFifo(
  db: ReturnType<typeof createDrizzleDb>,
  accountId: string,
  assetSymbol: string,
  network: string,
  quantity: bigint,
) {
  const rows = await db.select({
    direction: acctDigitalAssetMovement.direction,
    quantity: acctDigitalAssetMovement.quantity,
    bookValueMyr: acctDigitalAssetMovement.bookValueMyr,
  }).from(acctDigitalAssetMovement)
    .innerJoin(acctDigitalAssetEvent, eq(acctDigitalAssetEvent.eventId, acctDigitalAssetMovement.eventId))
    .where(and(
      eq(acctDigitalAssetMovement.accountId, accountId),
      eq(acctDigitalAssetMovement.assetSymbol, assetSymbol),
      eq(acctDigitalAssetMovement.network, network),
    ))
    .orderBy(asc(acctDigitalAssetEvent.eventDate), asc(acctDigitalAssetMovement.movementId));

  const lots: DigitalAssetFifoLot[] = [];
  for (const row of rows) {
    const units = parseDigitalAssetQuantity(row.quantity);
    if (row.direction === "IN") {
      lots.push({ remaining: units, valueCents: BigInt(amountCents(Number(row.bookValueMyr))) });
    } else {
      consumeDigitalAssetFifoLots(lots, units);
    }
  }
  return fromCents(consumeDigitalAssetFifoLots(lots, quantity));
}

function assertBalanced(lines: Array<{ accountId: string; debit: number; credit: number }>) {
  const debit = lines.reduce((sum, line) => sum + line.debit, 0);
  const credit = lines.reduce((sum, line) => sum + line.credit, 0);
  if (Math.abs(debit - credit) > 0.009) throw new Error("DIGITAL_ASSET_JOURNAL_UNBALANCED");
}

export async function createDigitalAssetEvent(database: D1Database, input: DigitalAssetEventInput) {
  const db = createDrizzleDb(database);
  if (Number.isNaN(input.eventDate.getTime())) throw new Error("DIGITAL_ASSET_DATE_INVALID");
  const quantity = parseDigitalAssetQuantity(input.quantity);
  const quantityValue = formatDigitalAssetQuantity(quantity);
  const type = input.eventType;
  const source = await getDigitalAccount(db, input.sourceAccountId);
  const destination = await getDigitalAccount(db, input.destinationAccountId);
  const counter = await getDigitalAccount(db, input.counterAccountId);
  const contra: AccountRow | null = counter && counter.accountType !== "DIGITAL_ASSET" ? counter : null;
  const assertContra = () => {
    if (!contra || contra.accountType === "DIGITAL_ASSET") throw new Error("DIGITAL_ASSET_COUNTER_ACCOUNT_INVALID");
  };
  const assertSource = () => {
    if (!source || source.accountType !== "DIGITAL_ASSET" || !source.assetSymbol || !source.network) {
      throw new Error("DIGITAL_ASSET_SOURCE_ACCOUNT_INVALID");
    }
  };
  const assertDestination = () => {
    if (!destination || destination.accountType !== "DIGITAL_ASSET" || !destination.assetSymbol || !destination.network) {
      throw new Error("DIGITAL_ASSET_DESTINATION_ACCOUNT_INVALID");
    }
  };

  let assetSymbol = source?.assetSymbol || destination?.assetSymbol || "";
  let network = source?.network || destination?.network || "";
  let inputCostMyr = 0;
  let outputValueMyr = amountCents(Number(input.outputValueMyr ?? 0)) / 100;
  let counterValueMyr = 0;
  let realisedGainLossMyr = 0;
  let movementOut: { account: AccountRow; asset: string; network: string; quantity: string; bookValueMyr: number } | null = null;
  let movementIn: { account: AccountRow; asset: string; network: string; quantity: string; bookValueMyr: number } | null = null;
  let counterAccountId: string | null = null;
  const journalLines: Array<{ accountId: string; debit: number; credit: number; memo: string }> = [];

  if (type === "OPENING_BALANCE" || type === "RECEIPT") {
    assertDestination();
    assertContra();
    if (contra!.accountType === "DIGITAL_ASSET") throw new Error("DIGITAL_ASSET_COUNTER_ACCOUNT_INVALID");
    if (outputValueMyr <= 0) throw new Error("DIGITAL_ASSET_MYR_VALUE_REQUIRED");
    assetSymbol = destination!.assetSymbol!;
    network = destination!.network!;
    if (type === "OPENING_BALANCE") {
      const [existingOpening] = await db.select({ movementId: acctDigitalAssetMovement.movementId })
        .from(acctDigitalAssetMovement)
        .where(eq(acctDigitalAssetMovement.accountId, destination!.accountId))
        .limit(1);
      if (existingOpening) throw new Error("DIGITAL_ASSET_OPENING_ALREADY_RECORDED");
    }
    assertFiatQuantityPrecision(destination!, quantity);
    counterValueMyr = type === "RECEIPT"
      ? amountCents(Number(input.counterValueMyr) > 0 ? Number(input.counterValueMyr) : outputValueMyr) / 100
      : outputValueMyr;
    if (counterValueMyr <= 0) throw new Error("DIGITAL_ASSET_COUNTER_VALUE_REQUIRED");
    if (contra!.accountType === "GATEWAY_CLEARING") {
      await assertGatewayClearingFunds(database, contra!.accountId, counterValueMyr, input.eventDate);
    }
    realisedGainLossMyr = fromCents(amountCents(outputValueMyr) - amountCents(counterValueMyr));
    movementIn = { account: destination!, asset: assetSymbol, network, quantity: quantityValue, bookValueMyr: outputValueMyr };
    counterAccountId = contra!.accountId;
    journalLines.push(
      { accountId: destination!.accountId, debit: outputValueMyr, credit: 0, memo: `${type} ${quantityValue} ${assetSymbol}` },
      { accountId: contra!.accountId, debit: 0, credit: counterValueMyr, memo: type === "RECEIPT" ? "Clear gateway / counter-account balance" : "Opening digital asset balance" },
    );
    if (realisedGainLossMyr > 0) {
      const gainId = await ensureSystemAccount(database, "SYS-FX-GAIN");
      journalLines.push({ accountId: gainId, debit: 0, credit: realisedGainLossMyr, memo: "Digital asset received above clearing book value" });
    } else if (realisedGainLossMyr < 0) {
      const lossId = await ensureSystemAccount(database, "SYS-FX-LOSS");
      journalLines.push({ accountId: lossId, debit: Math.abs(realisedGainLossMyr), credit: 0, memo: "Digital asset received below clearing book value" });
    }
  } else if (type === "TRANSFER") {
    assertSource();
    assertDestination();
    // A transfer may bridge the same token between networks (e.g. EVM USDT to TRC20 USDT).
    // It carries forward FIFO book cost and does not itself recognise a disposal gain/loss.
    if (source!.accountId === destination!.accountId || source!.assetSymbol !== destination!.assetSymbol) {
      throw new Error("DIGITAL_ASSET_TRANSFER_ACCOUNTS_INVALID");
    }
    assetSymbol = source!.assetSymbol!;
    network = source!.network!;
    assertFiatQuantityPrecision(source!, quantity);
    assertFiatQuantityPrecision(destination!, quantity);
    inputCostMyr = await consumeFifo(db, source!.accountId, assetSymbol, network, quantity);
    outputValueMyr = inputCostMyr;
    movementOut = { account: source!, asset: assetSymbol, network, quantity: quantityValue, bookValueMyr: inputCostMyr };
    movementIn = { account: destination!, asset: assetSymbol, network: destination!.network!, quantity: quantityValue, bookValueMyr: inputCostMyr };
    journalLines.push(
      { accountId: destination!.accountId, debit: inputCostMyr, credit: 0, memo: "Digital asset transferred in" },
      { accountId: source!.accountId, debit: 0, credit: inputCostMyr, memo: "Digital asset transferred out" },
    );
  } else if (type === "EXCHANGE" || type === "SALE") {
    assertSource();
    assertDestination();
    if (!input.outputQuantity) throw new Error("DIGITAL_ASSET_OUTPUT_QUANTITY_REQUIRED");
    const outputQuantity = parseDigitalAssetQuantity(input.outputQuantity);
    if (type === "SALE" && (destination!.assetSymbol !== "MYR" || destination!.network !== "FIAT")) {
      throw new Error("DIGITAL_ASSET_SALE_DESTINATION_MUST_BE_MYR");
    }
    if (type === "SALE") {
      assertFiatQuantityPrecision(destination!, outputQuantity);
      const receivedMyr = fromCents(amountCents(Number(formatDigitalAssetQuantity(outputQuantity))));
      if (Math.abs(receivedMyr - outputValueMyr) > 0.009) throw new Error("DIGITAL_ASSET_SALE_VALUE_MISMATCH");
    }
    if (type === "EXCHANGE" && source!.assetSymbol === destination!.assetSymbol && source!.network === destination!.network) {
      throw new Error("DIGITAL_ASSET_EXCHANGE_ASSET_UNCHANGED");
    }
    if (outputValueMyr <= 0) throw new Error("DIGITAL_ASSET_OUTPUT_VALUE_REQUIRED");
    assetSymbol = source!.assetSymbol!;
    network = source!.network!;
    assertFiatQuantityPrecision(source!, quantity);
    inputCostMyr = await consumeFifo(db, source!.accountId, assetSymbol, network, quantity);
    realisedGainLossMyr = fromCents(amountCents(outputValueMyr) - amountCents(inputCostMyr));
    movementOut = { account: source!, asset: assetSymbol, network, quantity: quantityValue, bookValueMyr: inputCostMyr };
    movementIn = {
      account: destination!,
      asset: destination!.assetSymbol!,
      network: destination!.network!,
      quantity: formatDigitalAssetQuantity(outputQuantity),
      bookValueMyr: outputValueMyr,
    };
    journalLines.push(
      { accountId: destination!.accountId, debit: outputValueMyr, credit: 0, memo: `Received ${formatDigitalAssetQuantity(outputQuantity)} ${destination!.assetSymbol}` },
      { accountId: source!.accountId, debit: 0, credit: inputCostMyr, memo: `Disposed ${quantityValue} ${assetSymbol} at FIFO book cost` },
    );
    if (realisedGainLossMyr > 0) {
      const gainId = await ensureSystemAccount(database, "SYS-FX-GAIN");
      journalLines.push({ accountId: gainId, debit: 0, credit: realisedGainLossMyr, memo: "Realised digital asset disposal gain" });
    } else if (realisedGainLossMyr < 0) {
      const lossId = await ensureSystemAccount(database, "SYS-FX-LOSS");
      journalLines.push({ accountId: lossId, debit: Math.abs(realisedGainLossMyr), credit: 0, memo: "Realised digital asset disposal loss" });
    }
  } else if (type === "SUPPLIER_TOPUP") {
    assertSource();
    const supplierKey = (input.supplierKey || "moogold").trim().toLowerCase();
    const supplierReference = input.supplierReference?.trim() || "";
    if (!/^[a-z0-9_-]{1,40}$/.test(supplierKey) || !supplierReference || supplierReference.length > 160) {
      throw new Error("DIGITAL_ASSET_SUPPLIER_REFERENCE_REQUIRED");
    }
    if (!input.txHash?.trim()) throw new Error("DIGITAL_ASSET_SUPPLIER_TX_HASH_REQUIRED");
    if (outputValueMyr <= 0) throw new Error("DIGITAL_ASSET_PREPAYMENT_VALUE_REQUIRED");
    assetSymbol = source!.assetSymbol!;
    network = source!.network!;
    const hasExchangeOutput = Boolean(input.outputAssetSymbol || input.outputNetwork || input.outputQuantity);
    if (hasExchangeOutput) {
      // SideShift may convert any supported EVM source asset/network into the
      // exact USDT-TRC20 amount requested by MooGold's one-time reload order.
      const outputAssetSymbol = validateSymbol(input.outputAssetSymbol ?? "");
      const outputNetwork = validateNetwork(input.outputNetwork ?? "");
      if (
        outputAssetSymbol !== "USDT" ||
        !["TRON", "TRC20"].includes(outputNetwork) ||
        !input.outputQuantity
      ) {
        throw new Error("DIGITAL_ASSET_SUPPLIER_TOPUP_OUTPUT_INVALID");
      }
      const outputQuantity = parseDigitalAssetQuantity(input.outputQuantity);
      input = {
        ...input,
        outputAssetSymbol,
        outputNetwork: "TRON",
        outputQuantity: formatDigitalAssetQuantity(outputQuantity),
      };
    } else if (assetSymbol.toUpperCase() !== "USDT" || !["TRON", "TRC20"].includes(network.toUpperCase())) {
      throw new Error("DIGITAL_ASSET_SUPPLIER_TOPUP_ASSET_INVALID");
    }
    assertFiatQuantityPrecision(source!, quantity);
    inputCostMyr = await consumeFifo(db, source!.accountId, assetSymbol, network, quantity);
    realisedGainLossMyr = fromCents(amountCents(outputValueMyr) - amountCents(inputCostMyr));
    movementOut = { account: source!, asset: assetSymbol, network, quantity: quantityValue, bookValueMyr: inputCostMyr };
    const prepaidId = await ensureSystemAccount(database, "SYS-SUPPLIER-PREPAID");
    journalLines.push(
      { accountId: prepaidId, debit: outputValueMyr, credit: 0, memo: `Supplier prepaid wallet top-up ${supplierKey} / ${supplierReference}` },
      { accountId: source!.accountId, debit: 0, credit: inputCostMyr, memo: `Paid ${quantityValue} ${assetSymbol} to supplier` },
    );
    if (realisedGainLossMyr > 0) {
      const gainId = await ensureSystemAccount(database, "SYS-FX-GAIN");
      journalLines.push({ accountId: gainId, debit: 0, credit: realisedGainLossMyr, memo: "Realised digital asset disposal gain" });
    } else if (realisedGainLossMyr < 0) {
      const lossId = await ensureSystemAccount(database, "SYS-FX-LOSS");
      journalLines.push({ accountId: lossId, debit: Math.abs(realisedGainLossMyr), credit: 0, memo: "Realised digital asset disposal loss" });
    }
    input = { ...input, supplierKey, supplierReference };
  } else if (type === "FIAT_WITHDRAWAL") {
    assertSource();
    assertContra();
    if (source!.assetSymbol !== "MYR" || source!.network !== "FIAT" || contra!.accountType !== "BANK") {
      throw new Error("DIGITAL_ASSET_FIAT_WITHDRAWAL_ACCOUNTS_INVALID");
    }
    assetSymbol = "MYR";
    network = "FIAT";
    assertFiatQuantityPrecision(source!, quantity);
    inputCostMyr = await consumeFifo(db, source!.accountId, assetSymbol, network, quantity);
    const amountMyr = fromCents(amountCents(Number(formatDigitalAssetQuantity(quantity))));
    if (Math.abs(inputCostMyr - amountMyr) > 0.01) throw new Error("DIGITAL_ASSET_FIAT_BALANCE_MISMATCH");
    movementOut = { account: source!, asset: assetSymbol, network, quantity: quantityValue, bookValueMyr: inputCostMyr };
    counterAccountId = contra!.accountId;
    journalLines.push(
      { accountId: contra!.accountId, debit: amountMyr, credit: 0, memo: "Luno MYR withdrawal received by bank" },
      { accountId: source!.accountId, debit: 0, credit: amountMyr, memo: "MYR withdrawn from Luno" },
    );
  } else if (type === "FEE") {
    if (source) {
      assertSource();
      assetSymbol = source.assetSymbol!;
      network = source.network!;
      assertFiatQuantityPrecision(source, quantity);
      inputCostMyr = await consumeFifo(db, source.accountId, assetSymbol, network, quantity);
      outputValueMyr = amountCents(Number(input.outputValueMyr ?? 0)) / 100;
      if (outputValueMyr <= 0) throw new Error("DIGITAL_ASSET_FEE_VALUE_REQUIRED");
      assertFiatQuantityPrecision(source, quantity);
      if (assetSymbol === "MYR" && Math.abs(outputValueMyr - fromCents(amountCents(Number(quantityValue)))) > 0.009) {
        throw new Error("DIGITAL_ASSET_FEE_VALUE_MISMATCH");
      }
      realisedGainLossMyr = fromCents(amountCents(outputValueMyr) - amountCents(inputCostMyr));
      movementOut = { account: source, asset: assetSymbol, network, quantity: quantityValue, bookValueMyr: inputCostMyr };
      const expenseId = await ensureSystemAccount(database, "SYS-PAYMENT-FEE");
      journalLines.push(
        { accountId: expenseId, debit: outputValueMyr, credit: 0, memo: `Digital asset / network fee ${quantityValue} ${assetSymbol}` },
        { accountId: source.accountId, debit: 0, credit: inputCostMyr, memo: "Digital asset fee paid at FIFO cost" },
      );
      if (realisedGainLossMyr > 0) {
        const gainId = await ensureSystemAccount(database, "SYS-FX-GAIN");
        journalLines.push({ accountId: gainId, debit: 0, credit: realisedGainLossMyr, memo: "Digital asset disposal gain on fee payment" });
      } else if (realisedGainLossMyr < 0) {
        const lossId = await ensureSystemAccount(database, "SYS-FX-LOSS");
        journalLines.push({ accountId: lossId, debit: Math.abs(realisedGainLossMyr), credit: 0, memo: "Digital asset disposal loss on fee payment" });
      }
    } else {
      assertContra();
      if (contra!.accountType !== "GATEWAY_CLEARING" || outputValueMyr <= 0) {
        throw new Error("DIGITAL_ASSET_FEE_ACCOUNT_INVALID");
      }
      await assertGatewayClearingFunds(database, contra!.accountId, outputValueMyr, input.eventDate);
      assetSymbol = validateSymbol(input.assetSymbol ?? "");
      network = validateNetwork(input.network ?? "OFFCHAIN");
      counterAccountId = contra!.accountId;
      const expenseId = await ensureSystemAccount(database, "SYS-PAYMENT-FEE");
      journalLines.push(
        { accountId: expenseId, debit: outputValueMyr, credit: 0, memo: `Paymegate / gateway fee ${quantityValue} ${assetSymbol}` },
        { accountId: contra!.accountId, debit: 0, credit: outputValueMyr, memo: "Gateway fee deducted from clearing balance" },
      );
    }
  } else {
    throw new Error("DIGITAL_ASSET_EVENT_TYPE_INVALID");
  }

  const txHash = input.txHash?.trim() || null;
  const externalRef = input.externalRef?.trim() || null;
  const supplierRefForDuplicate = input.supplierReference?.trim() || null;
  if (type === "SUPPLIER_TOPUP" && supplierRefForDuplicate) {
    const duplicateConditions = [
      eq(acctDigitalAssetEvent.supplierReference, supplierRefForDuplicate),
      ...(txHash ? [eq(acctDigitalAssetEvent.txHash, txHash)] : []),
    ];
    const existingTopup = await db.select({ eventId: acctDigitalAssetEvent.eventId })
      .from(acctDigitalAssetEvent)
      .where(and(
        eq(acctDigitalAssetEvent.eventType, "SUPPLIER_TOPUP"),
        eq(acctDigitalAssetEvent.supplierKey, (input.supplierKey || "moogold").trim().toLowerCase()),
        or(...duplicateConditions),
      ))
      .limit(1);
    if (existingTopup.length) throw new Error("DIGITAL_ASSET_EVENT_ALREADY_RECORDED");
  }
  const duplicateCandidates = new Map<string, typeof acctDigitalAssetEvent.$inferSelect>();
  for (const [field, value] of [
    ["txHash", txHash],
    ["externalRef", externalRef],
    ["supplierReference", type === "SUPPLIER_TOPUP" ? supplierRefForDuplicate : null],
  ] as const) {
    if (!value) continue;
    const column = field === "txHash"
      ? acctDigitalAssetEvent.txHash
      : field === "externalRef"
        ? acctDigitalAssetEvent.externalRef
        : acctDigitalAssetEvent.supplierReference;
    const matches = await db.select().from(acctDigitalAssetEvent).where(eq(column, value));
    for (const row of matches) duplicateCandidates.set(row.eventId, row);
  }
  const duplicateEvent = [...duplicateCandidates.values()].find((row) =>
    row.eventType === type
    && row.sourceAccountId === (source?.accountId ?? null)
    && row.destinationAccountId === (destination?.accountId ?? null)
    && row.assetSymbol === assetSymbol
    && row.network === network
    && row.quantity === quantityValue
    && (type !== "RECEIPT" || Math.abs(Number(row.counterValueMyr) - counterValueMyr) < 0.005)
    && (type !== "SUPPLIER_TOPUP" || row.supplierKey === (input.supplierKey || "moogold").trim().toLowerCase()),
  );
  if (duplicateEvent) throw new Error("DIGITAL_ASSET_EVENT_ALREADY_RECORDED");

  // Every wallet movement must be entered in chronological order. This keeps
  // historical FIFO lots stable rather than silently re-costing posted disposals.
  for (const accountId of new Set([source?.accountId, destination?.accountId].filter((id): id is string => Boolean(id)))) {
    const lastDate = await getLastMovementDate(db, accountId);
    if (lastDate !== null && input.eventDate.getTime() < lastDate) throw new Error("DIGITAL_ASSET_BACKDATED_EVENT");
  }

  assertBalanced(journalLines);
  const eventId = `DAE-${crypto.randomUUID()}`;
  const journalEntryId = `JRN-${crypto.randomUUID()}`;
  const now = new Date();
  const description = input.notes?.trim()
    || `${type}: ${quantityValue} ${assetSymbol}${network ? ` / ${network}` : ""}`;
  const finalCounterAccountId = counterAccountId || (type === "OPENING_BALANCE" || type === "RECEIPT" ? contra?.accountId ?? null : null);
  const supplierKey = type === "SUPPLIER_TOPUP" ? (input.supplierKey || "moogold").trim().toLowerCase() : null;
  const supplierReference = type === "SUPPLIER_TOPUP" ? input.supplierReference?.trim() || null : null;
  const statements: D1PreparedStatement[] = [
    database.prepare(
      "INSERT INTO acctJournalEntry (entryId, entryDate, sourceType, sourceId, description, createdAt, createdBy) VALUES (?, ?, 'DIGITAL_ASSET_EVENT', ?, ?, ?, ?)",
    ).bind(journalEntryId, input.eventDate.getTime(), eventId, description.slice(0, 500), now.getTime(), input.createdBy ?? null),
    database.prepare(
      "INSERT INTO acctDigitalAssetEvent (eventId, eventDate, eventType, sourceAccountId, destinationAccountId, counterAccountId, assetSymbol, network, quantity, outputAssetSymbol, outputNetwork, outputQuantity, outputValueMyr, counterValueMyr, inputCostMyr, realisedGainLossMyr, supplierKey, supplierReference, externalRef, txHash, counterpartyAddress, exchangeRateSource, evidenceRef, notes, journalEntryId, createdAt, createdBy) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      eventId, input.eventDate.getTime(), type, source?.accountId ?? null, destination?.accountId ?? null, finalCounterAccountId,
      assetSymbol, network, quantityValue, input.outputAssetSymbol ?? destination?.assetSymbol ?? null, input.outputNetwork ?? destination?.network ?? null,
      input.outputQuantity?.trim() || null, outputValueMyr, counterValueMyr, inputCostMyr, realisedGainLossMyr, supplierKey,
      supplierReference, externalRef, txHash, input.counterpartyAddress?.trim() || null,
      input.exchangeRateSource?.trim() || null, input.evidenceRef?.trim() || null, input.notes?.trim() || null,
      journalEntryId, now.getTime(), input.createdBy ?? null,
    ),
    ...journalLines.map((line) => database.prepare(
      "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) VALUES (?, ?, ?, ?, ?)",
    ).bind(journalEntryId, line.accountId, line.debit, line.credit, line.memo)),
  ];

  for (const movement of [movementOut, movementIn]) {
    if (!movement) continue;
    statements.push(database.prepare(
      "INSERT INTO acctDigitalAssetMovement (eventId, accountId, assetSymbol, network, direction, quantity, bookValueMyr, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      eventId,
      movement.account.accountId,
      movement.asset,
      movement.network,
      movement === movementOut ? "OUT" : "IN",
      movement.quantity,
      movement.bookValueMyr,
      now.getTime(),
    ));
  }
  if (type === "SUPPLIER_TOPUP") {
    statements.push(database.prepare(
      "INSERT INTO acctGeneralLedger (entryId, entryDate, type, description, journalEntryId, amountMyr, isTaxDeductible, createdAt, createdBy, updatedAt) VALUES (?, ?, 'Prepayment', ?, ?, ?, 0, ?, ?, ?)",
    ).bind(
      `GL-${crypto.randomUUID()}`,
      input.eventDate.getTime(),
      `Crypto-funded supplier prepayment ${supplierReference} [supplier:${supplierKey}] [crypto-topup] ${assetSymbol} ${quantityValue}`,
      journalEntryId,
      -outputValueMyr,
      now.getTime(),
      input.createdBy ?? null,
      now.getTime(),
    ));
  } else if (type === "FEE") {
    statements.push(database.prepare(
      "INSERT INTO acctGeneralLedger (entryId, entryDate, type, description, journalEntryId, amountMyr, isTaxDeductible, createdAt, createdBy, updatedAt) VALUES (?, ?, 'Expense', ?, ?, ?, 0, ?, ?, ?)",
    ).bind(
      `GL-${crypto.randomUUID()}`,
      input.eventDate.getTime(),
      `Digital asset / gateway processing fee [crypto-fee] ${input.externalRef || input.txHash || eventId}`,
      journalEntryId,
      -outputValueMyr,
      now.getTime(),
      input.createdBy ?? null,
      now.getTime(),
    ));
  }
  await database.batch(statements);
  return {
    eventId,
    journalEntryId,
    eventType: type,
    inputCostMyr,
    outputValueMyr,
    counterValueMyr,
    realisedGainLossMyr,
    alreadyRecorded: false,
  };
}

export async function listDigitalAssetLedger(database: D1Database) {
  const db = createDrizzleDb(database);
  const accounts = await db.select().from(acctAccount)
    .where(eq(acctAccount.accountType, "DIGITAL_ASSET"))
    .orderBy(asc(acctAccount.accountName));
  const movements = await db.select({
    accountId: acctDigitalAssetMovement.accountId,
    assetSymbol: acctDigitalAssetMovement.assetSymbol,
    network: acctDigitalAssetMovement.network,
    direction: acctDigitalAssetMovement.direction,
    quantity: acctDigitalAssetMovement.quantity,
    bookValueMyr: acctDigitalAssetMovement.bookValueMyr,
  }).from(acctDigitalAssetMovement);
  const totals = new Map<string, { units: bigint; valueMyr: number }>();
  for (const movement of movements) {
    const key = movement.accountId;
    const current = totals.get(key) ?? { units: 0n, valueMyr: 0 };
    const units = parseDigitalAssetQuantity(movement.quantity);
    current.units += movement.direction === "IN" ? units : -units;
    current.valueMyr += movement.direction === "IN" ? Number(movement.bookValueMyr) : -Number(movement.bookValueMyr);
    totals.set(key, current);
  }
  const accountItems = accounts.map((account) => {
    const balance = totals.get(account.accountId) ?? { units: 0n, valueMyr: 0 };
    return {
      accountId: account.accountId,
      accountName: account.accountName,
      providerKey: account.providerKey,
      custodianKey: account.custodianKey,
      assetSymbol: account.assetSymbol,
      network: account.network,
      walletAddress: account.walletAddress,
      tokenContractAddress: account.tokenContractAddress,
      notes: account.notes,
      balanceQuantity: formatDigitalAssetQuantity(balance.units),
      balanceMyr: fromCents(amountCents(Math.abs(balance.valueMyr))) * Math.sign(balance.valueMyr),
    };
  });
  const events = await db.select().from(acctDigitalAssetEvent)
    .orderBy(desc(acctDigitalAssetEvent.eventDate), desc(acctDigitalAssetEvent.createdAt))
    .limit(300);
  const accountNames = new Map(accounts.map((account) => [account.accountId, account.accountName]));
  return {
    accounts: accountItems,
    events: events.map((event) => ({
      ...event,
      eventDate: event.eventDate.toISOString(),
      createdAt: event.createdAt.toISOString(),
      sourceAccountName: event.sourceAccountId ? accountNames.get(event.sourceAccountId) || event.sourceAccountId : null,
      destinationAccountName: event.destinationAccountId ? accountNames.get(event.destinationAccountId) || event.destinationAccountId : null,
    })),
  };
}

export async function exportDigitalAssetEventsCsv(database: D1Database, from: Date, to: Date) {
  const db = createDrizzleDb(database);
  const rows = await db.select().from(acctDigitalAssetEvent)
    .where(and(gte(acctDigitalAssetEvent.eventDate, from), lt(acctDigitalAssetEvent.eventDate, to)))
    .orderBy(asc(acctDigitalAssetEvent.eventDate));
  const filtered = rows;
  const headers = ["Event_ID", "Date", "Type", "Source_Account", "Destination_Account", "Counter_Account", "Asset", "Network", "Quantity", "Output_Asset", "Output_Network", "Output_Quantity", "Output_Value_MYR", "Counter_Value_MYR", "FIFO_Cost_MYR", "Realised_Gain_Loss_MYR", "Supplier", "Supplier_Reference", "External_Reference", "Tx_Hash", "Counterparty_Address", "FX_Source", "Evidence", "Notes"];
  const lines = [headers.join(",")];
  const escape = (value: unknown) => {
    const text = value === null || value === undefined ? "" : String(value);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  for (const row of filtered) {
    lines.push([
      row.eventId, row.eventDate.toISOString(), row.eventType, row.sourceAccountId, row.destinationAccountId, row.counterAccountId,
      row.assetSymbol, row.network, row.quantity, row.outputAssetSymbol, row.outputNetwork, row.outputQuantity, row.outputValueMyr, row.counterValueMyr,
      row.inputCostMyr, row.realisedGainLossMyr, row.supplierKey, row.supplierReference, row.externalRef, row.txHash,
      row.counterpartyAddress, row.exchangeRateSource, row.evidenceRef, row.notes,
    ].map(escape).join(","));
  }
  return lines.join("\n");
}
