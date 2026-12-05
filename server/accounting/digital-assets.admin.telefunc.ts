import { and, eq } from "drizzle-orm";
import { telefuncAction } from "@/server/telefunc-action";
import { acctAccount } from "@/database/drizzle/schema-settlement";
import { getTurnkeyEvmAutomationAssets, getTurnkeyEvmNativeAutomationAssets } from "@/server/supplier/evm-transfer";
import { requireAdmin, requireAdminSecure } from "@/server/telefunc-context";
import { appError } from "@/lib/app-error";
import { writeAuditLog } from "./audit";
import { assertStepUp } from "@/server/security/step-up";
import { ensureSystemAccount } from "./accounts";
import {
  createDigitalAssetAccount,
  createDigitalAssetEvent,
  exportDigitalAssetEventsCsv,
  listDigitalAssetLedger,
  type DigitalAssetEventInput,
} from "./digital-assets";
import type { DigitalAssetEventType } from "@/database/drizzle/schema-digital-assets";

const EVENT_TYPES = new Set<DigitalAssetEventType>([
  "OPENING_BALANCE", "RECEIPT", "TRANSFER", "EXCHANGE", "SALE",
  "SUPPLIER_TOPUP", "FIAT_WITHDRAWAL", "FEE",
]);

function failDigitalAsset(cause: unknown): never {
  const message = cause instanceof Error ? cause.message : "DIGITAL_ASSET_OPERATION_FAILED";
  if (message.startsWith("DIGITAL_ASSET_")) appError(message as never);
  throw cause;
}

export const onGetDigitalAssetLedger = telefuncAction(async () => {
  const { database } = requireAdmin();
  await Promise.all([
    ensureSystemAccount(database, "SYS-OWNER-CURRENT"),
    ensureSystemAccount(database, "SYS-SUPPLIER-PREPAID"),
  ]);
  return listDigitalAssetLedger(database);
});

export const onCreateDigitalAssetAccount = telefuncAction(async (input: {
  accountName: string;
  providerKey: string;
  custodianKey?: string;
  assetSymbol: string;
  network: string;
  walletAddress?: string;
  tokenContractAddress?: string;
  notes?: string;
}) => {
  const { database, adminUserId } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  try {
    const result = await createDigitalAssetAccount(database, {
      accountName: String(input?.accountName ?? ""),
      providerKey: String(input?.providerKey ?? ""),
      custodianKey: String(input?.custodianKey ?? ""),
      assetSymbol: String(input?.assetSymbol ?? ""),
      network: String(input?.network ?? ""),
      walletAddress: input?.walletAddress,
      tokenContractAddress: input?.tokenContractAddress,
      notes: input?.notes,
      createdBy: adminUserId,
    });
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: "DIGITAL_ASSET_ACCOUNT_CREATE",
      entityType: "acctAccount",
      entityId: result.accountId,
      after: result,
    });
    return result;
  } catch (cause) {
    return failDigitalAsset(cause);
  }
});

export const onCreateDigitalAssetEvent = telefuncAction(async (input: {
  eventDate: string;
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
  supplierKey?: string;
  supplierReference?: string;
  externalRef?: string;
  txHash?: string;
  counterpartyAddress?: string;
  exchangeRateSource?: string;
  evidenceRef?: string;
  notes?: string;
}) => {
  const { database, adminUserId } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  if (!input || !EVENT_TYPES.has(input.eventType)) appError("DIGITAL_ASSET_EVENT_TYPE_INVALID");
  const eventDate = new Date(input.eventDate);
  if (Number.isNaN(eventDate.getTime())) appError("DATE_INVALID");
  const payload: DigitalAssetEventInput = {
    eventDate,
    eventType: input.eventType,
    sourceAccountId: input.sourceAccountId ?? null,
    destinationAccountId: input.destinationAccountId ?? null,
    counterAccountId: input.counterAccountId ?? null,
    quantity: String(input.quantity ?? ""),
    outputQuantity: input.outputQuantity ?? null,
    outputAssetSymbol: input.outputAssetSymbol ?? null,
    outputNetwork: input.outputNetwork ?? null,
    outputValueMyr: Number(input.outputValueMyr ?? 0),
    counterValueMyr: Number(input.counterValueMyr ?? 0),
    assetSymbol: input.assetSymbol,
    network: input.network,
    supplierKey: input.supplierKey,
    supplierReference: input.supplierReference,
    externalRef: input.externalRef,
    txHash: input.txHash,
    counterpartyAddress: input.counterpartyAddress,
    exchangeRateSource: input.exchangeRateSource,
    evidenceRef: input.evidenceRef,
    notes: input.notes,
    createdBy: adminUserId,
  };
  try {
    const result = await createDigitalAssetEvent(database, payload);
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: "DIGITAL_ASSET_EVENT_CREATE",
      entityType: "acctDigitalAssetEvent",
      entityId: result.eventId,
      after: { ...result, ...payload, eventDate: eventDate.toISOString() },
    });
    return result;
  } catch (cause) {
    return failDigitalAsset(cause);
  }
});

export const onExportDigitalAssetLedger = telefuncAction(async (input: {
  startDate: string;
  endDate: string;
}) => {
  const { database } = requireAdmin();
  const from = new Date(input.startDate);
  const end = new Date(input.endDate);
  if (Number.isNaN(from.getTime()) || Number.isNaN(end.getTime()) || end < from) appError("DATE_INVALID");
  const to = new Date(end.getTime() + 24 * 60 * 60 * 1000);
  return { csv: await exportDigitalAssetEventsCsv(database, from, to) };
});


/**
 * Provision zero-opening-balance ledger subaccounts for every stablecoin and
 * native asset explicitly configured for Turnkey EVM automation.
 * Existing matching accounts are reused; no quantity or MYR value is fabricated.
 */
export const onProvisionTurnkeyEvmAutomationAccounts = telefuncAction(async () => {
  const { database, db, adminUserId, context } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  const runtime = context.env ?? {};
  const walletAddress = String(runtime.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? runtime.SIDESHIFT_REFUND_ADDRESS ?? "").trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(walletAddress)) appError("PAYMEGATE_EVM_PAYOUT_ADDRESS_INVALID");

  const stableAssets = getTurnkeyEvmAutomationAssets(runtime);
  const nativeAssets = getTurnkeyEvmNativeAutomationAssets(runtime);
  const existingAccounts = await db.select().from(acctAccount).where(and(
    eq(acctAccount.accountType, "DIGITAL_ASSET"),
    eq(acctAccount.providerKey, "PAYMEGATE"),
    eq(acctAccount.custodianKey, "TURNKEY"),
  ));
  const created: Array<{ accountId: string; network: string; assetSymbol: string }> = [];
  const skipped: Array<{ accountId: string; network: string; assetSymbol: string }> = [];
  const now = new Date();

  const provision = async (asset: { network: string; assetSymbol: string; tokenContractAddress?: string }) => {
    const contract = asset.tokenContractAddress?.toLowerCase() ?? null;
    const existing = existingAccounts.find((row) =>
      row.network?.toUpperCase() === asset.network
      && row.assetSymbol?.toUpperCase() === asset.assetSymbol
      && (row.tokenContractAddress?.toLowerCase() ?? null) === contract
      && row.walletAddress?.toLowerCase() === walletAddress,
    );
    if (existing) {
      if (!existing.isActive) throw new Error("TURNKEY_EVM_LEDGER_ACCOUNT_INACTIVE_REQUIRES_REVIEW");
      skipped.push({ accountId: existing.accountId, network: asset.network, assetSymbol: asset.assetSymbol });
      return;
    }

    const accountId = `DA-PAYMEGATE-TURNKEY-${asset.assetSymbol}-${asset.network}`;
    const [idCollision] = await db.select().from(acctAccount)
      .where(eq(acctAccount.accountId, accountId)).limit(1);
    if (idCollision) {
      throw new Error("TURNKEY_EVM_LEDGER_ACCOUNT_IDENTITY_CONFLICT");
    }
    const row = {
      accountId,
      accountType: "DIGITAL_ASSET" as const,
      accountName: `Paymegate / Turnkey — ${asset.assetSymbol} (${asset.network})`,
      providerKey: "PAYMEGATE",
      custodianKey: "TURNKEY",
      assetSymbol: asset.assetSymbol,
      network: asset.network,
      walletAddress,
      tokenContractAddress: contract,
      currency: "MYR",
      openingBalanceMyr: 0,
      isSystem: false,
      isActive: true,
      notes: "Automation ledger account. Zero opening balance; chain quantity must be recognized only through verified events.",
      createdAt: now,
      updatedAt: now,
    };
    try {
      await db.insert(acctAccount).values(row);
      created.push({ accountId, network: asset.network, assetSymbol: asset.assetSymbol });
    } catch (cause) {
      const [raced] = await db.select().from(acctAccount)
        .where(eq(acctAccount.accountId, accountId)).limit(1);
      if (!raced || raced.network?.toUpperCase() !== asset.network
        || raced.assetSymbol?.toUpperCase() !== asset.assetSymbol
        || (raced.tokenContractAddress?.toLowerCase() ?? null) !== contract
        || raced.walletAddress?.toLowerCase() !== walletAddress) {
        throw cause;
      }
      if (!raced.isActive) throw new Error("TURNKEY_EVM_LEDGER_ACCOUNT_INACTIVE_REQUIRES_REVIEW");
      skipped.push({ accountId: raced.accountId, network: asset.network, assetSymbol: asset.assetSymbol });
    }
  };

  for (const asset of stableAssets) await provision(asset);
  for (const asset of nativeAssets) await provision(asset);

  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "TURNKEY_EVM_LEDGER_ACCOUNTS_PROVISIONED",
    entityType: "acctAccount",
    entityId: walletAddress,
    after: { created, skipped, stableAssetsConfigured: stableAssets.length, nativeAssetsConfigured: nativeAssets.length },
    note: "Provisioned missing zero-opening-balance Turnkey EVM digital-asset accounts from the explicit automation allowlists.",
  });
  return {
    walletAddress,
    configuredStableAssets: stableAssets.length,
    configuredNativeAssets: nativeAssets.length,
    created,
    skipped,
    createdCount: created.length,
    skippedCount: skipped.length,
  };
});
