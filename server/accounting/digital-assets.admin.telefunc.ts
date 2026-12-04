import { telefuncAction } from "@/server/telefunc-action";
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
