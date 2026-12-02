import { and, asc, count, desc, eq, like, or } from "drizzle-orm";
import { telefuncAction } from "@/server/telefunc-action";
import { requireAdminSecure } from "@/server/telefunc-context";
import { assertSafeSupplierBaseUrl } from "./url-guard";
import { writeAuditLog } from "@/server/accounting/audit";
import { resolveTransactionFxRate, round2 } from "@/server/accounting/fx";
import { enforceSecurityRateLimit } from "@/server/security/rate-limit";
import { assertStepUp } from "@/server/security/step-up";
import { appError } from "@/lib/app-error";
import { productSku, productV2, supplierAccount, supplierBinding, supplierOrder } from "@/database/drizzle/schema";
import { createSupplierAdapter, createSupplierAdapterFromAccount } from "./providers/factory";
import { MoogoldAdapter } from "./providers/moogold";
import { loadSupplierCredentials, sealCredentials, credentialsConfigured } from "./credentials";
import {
  normalizeLegacyProtocolVersion,
  protocolVersionForProvider,
  supplierAccountInputSchema,
  supplierAccountEditSchema,
  supplierAccountIdSchema,
  supplierAccountEnabledSchema,
  supplierListQuerySchema,
} from "./schema";

function normalizedOrigin(baseUrl: string) {
  return assertSafeSupplierBaseUrl(baseUrl);
}

function publicAccount(record: typeof supplierAccount.$inferSelect) {
  return { ...record, credentialsJson: undefined, credentialsConfigured: credentialsConfigured(record.credentialsJson) };
}

export const onListSupplierAccounts = telefuncAction(async (input: unknown = {}) => {
  const { db } = await requireAdminSecure();
  const parsed = supplierListQuerySchema.safeParse(input);
  if (!parsed.success) appError("SUPPLIER_ACCOUNT_INPUT_INVALID");
  const search = parsed.data.search ?? "";
  const page = parsed.data.page ?? 1;
  const pageSize = parsed.data.pageSize ?? 20;
  const where = search
    ? or(like(supplierAccount.name, `%${search}%`), like(supplierAccount.baseUrl, `%${search}%`))
    : undefined;
  const [items, totalRows] = await Promise.all([
    db
      .select()
      .from(supplierAccount)
      .where(where)
      .orderBy(desc(supplierAccount.enabled), asc(supplierAccount.name))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ value: count() }).from(supplierAccount).where(where),
  ]);
  return { items: items.map(publicAccount), total: totalRows[0]?.value ?? 0, page, pageSize };
});

export const onSaveSupplierAccount = telefuncAction(async (input: unknown) => {
  const { database, db, adminUserId } = await requireAdminSecure();
  if (input && typeof input === "object" && "id" in input) {
    const edit = supplierAccountEditSchema.safeParse(input);
    if (!edit.success) appError("SUPPLIER_ACCOUNT_INPUT_INVALID");
    const [existing] = await db
      .select({ id: supplierAccount.id, provider: supplierAccount.provider, credentialsRevision: supplierAccount.credentialsRevision })
      .from(supplierAccount)
      .where(eq(supplierAccount.id, edit.data.id))
      .limit(1);
    if (!existing) appError("SUPPLIER_ACCOUNT_NOT_FOUND");
    const origin = normalizedOrigin(edit.data.baseUrl);
    const credentials = edit.data.credentials;
    if (credentials) await assertStepUp(database, adminUserId);
    const [updated] = await db
      .update(supplierAccount)
      .set({
        name: edit.data.name,
        baseUrl: edit.data.baseUrl,
        normalizedApiOrigin: origin,
        ...(existing.provider === "moogold" ? { currency: "MYR", currencyDecimals: 2 } : {}),
        ...(credentials
          ? {
              credentialsJson: await sealCredentials(credentials),
              credentialsRevision: existing.credentialsRevision + 1,
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(supplierAccount.id, edit.data.id))
      .returning();
    if (!updated) appError("SUPPLIER_ACCOUNT_NOT_FOUND");
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: credentials ? "SUPPLIER_ACCOUNT_CREDENTIALS_UPDATED" : "SUPPLIER_ACCOUNT_UPDATED",
      entityType: "supplierAccount",
      entityId: updated.id,
      note: updated.provider,
    });
    return publicAccount(updated);
  }
  const data = supplierAccountInputSchema.safeParse(input);
  if (!data.success) appError("SUPPLIER_ACCOUNT_INPUT_INVALID");
  const origin = normalizedOrigin(data.data.baseUrl);
  // Must pass protocolVersion (or rely on provider default) — previously only provider was passed → always invalid.
  const protocolVersion = protocolVersionForProvider(data.data.provider, data.data.protocolVersion);
  if (data.data.credentials === undefined) appError("SUPPLIER_ACCOUNT_INPUT_INVALID");
  await assertStepUp(database, adminUserId);
  const now = new Date();
  const result = await db
    .insert(supplierAccount)
    .values({
      id: crypto.randomUUID(),
      provider: data.data.provider,
      baseUrl: data.data.baseUrl,
      normalizedApiOrigin: origin,
      protocolVersion,
      name: data.data.name,
      currency: data.data.provider === "moogold" ? "MYR" : data.data.currency,
      currencyDecimals: data.data.provider === "moogold" ? 2 : data.data.currencyDecimals,
      credentialsJson: await sealCredentials(data.data.credentials),
      reserveBalanceMinor: data.data.reserveBalanceMinor,
      lowBalanceMinor: data.data.lowBalanceMinor,
      maxOrderCostMinor: data.data.maxOrderCostMinor,
      enabled: data.data.enabled,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  const created = result[0];
  if (!created) appError("SUPPLIER_ACCOUNT_INPUT_INVALID");
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "SUPPLIER_ACCOUNT_CREATED",
    entityType: "supplierAccount",
    entityId: created.id,
    note: created.provider,
  });
  return publicAccount(created);
});

export const onSetSupplierAccountEnabled = telefuncAction(async (input: unknown) => {
  const { database, db, adminUserId } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  const parsed = supplierAccountEnabledSchema.safeParse(input);
  if (!parsed.success) appError("SUPPLIER_ACCOUNT_INPUT_INVALID");
  const [updated] = await db
    .update(supplierAccount)
    .set({ enabled: parsed.data.enabled, updatedAt: new Date() })
    .where(eq(supplierAccount.id, parsed.data.id))
    .returning();
  if (!updated) appError("SUPPLIER_ACCOUNT_NOT_FOUND");
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: parsed.data.enabled ? "SUPPLIER_ACCOUNT_ENABLED" : "SUPPLIER_ACCOUNT_DISABLED",
    entityType: "supplierAccount",
    entityId: updated.id,
    note: updated.provider,
  });
  return publicAccount(updated);
});

export const onDeleteSupplierAccount = telefuncAction(async (input: unknown) => {
  const { database, db, adminUserId } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  const parsed = supplierAccountIdSchema.safeParse(input);
  if (!parsed.success) appError("SUPPLIER_ACCOUNT_INPUT_INVALID");
  const [account] = await db.select().from(supplierAccount).where(eq(supplierAccount.id, parsed.data.id)).limit(1);
  if (!account) appError("SUPPLIER_ACCOUNT_NOT_FOUND");
  const [binding] = await db
    .select({ id: supplierBinding.id })
    .from(supplierBinding)
    .innerJoin(productSku, eq(productSku.id, supplierBinding.productSkuId))
    .innerJoin(productV2, eq(productV2.id, productSku.productId))
    .where(
      and(
        eq(supplierBinding.provider, account.provider),
        eq(supplierBinding.normalizedApiOrigin, account.normalizedApiOrigin),
        eq(supplierBinding.protocolVersion, account.protocolVersion),
      ),
    )
    .limit(1);
  const [referencedOrder] = await db
    .select({ id: supplierOrder.id })
    .from(supplierOrder)
    .where(eq(supplierOrder.selectedAccountId, account.id))
    .limit(1);
  if (binding || referencedOrder) {
    const [disabled] = await db
      .update(supplierAccount)
      .set({ enabled: false, updatedAt: new Date() })
      .where(eq(supplierAccount.id, account.id))
      .returning({ id: supplierAccount.id });
    if (!disabled) appError("SUPPLIER_ACCOUNT_NOT_FOUND");
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: "SUPPLIER_ACCOUNT_DISABLED",
      entityType: "supplierAccount",
      entityId: account.id,
      note: account.provider,
    });
    return { id: disabled.id, disabled: true };
  }
  const [result] = await db.delete(supplierAccount).where(eq(supplierAccount.id, account.id)).returning({ id: supplierAccount.id });
  if (!result) appError("SUPPLIER_ACCOUNT_NOT_FOUND");
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "SUPPLIER_ACCOUNT_DELETED",
    entityType: "supplierAccount",
    entityId: account.id,
    note: account.provider,
  });
  return { id: result.id, disabled: false };
});

export const onTestSupplierAccount = telefuncAction(async (input: unknown) => {
  const { database, db, adminUserId, context } = await requireAdminSecure();
  await enforceSecurityRateLimit(database, {
    action: "ADMIN_TELEFUNC",
    clientIp: context.clientIp,
    extra: `supplier-test:${adminUserId}`,
  });
  const parsed = supplierAccountIdSchema.safeParse(input);
  if (!parsed.success) appError("SUPPLIER_ACCOUNT_INPUT_INVALID");
  const [account] = await db.select().from(supplierAccount).where(eq(supplierAccount.id, parsed.data.id)).limit(1);
  if (!account) appError("SUPPLIER_ACCOUNT_NOT_FOUND");
  const adapter = createSupplierAdapter({
    provider: account.provider,
    protocolVersion: normalizeLegacyProtocolVersion(account.provider, account.protocolVersion),
    baseUrl: account.baseUrl,
    credentials: await loadSupplierCredentials(account.credentialsJson),
    currency: account.currency,
    currencyDecimals: account.currencyDecimals,
    fixieUrl: typeof context.env?.FIXIE_URL === "string" ? context.env.FIXIE_URL : undefined,
  });
  const result = await adapter.testConnection();
  await db
    .update(supplierAccount)
    .set({
      ...(account.provider === "moogold" ? { currency: "MYR", currencyDecimals: 2 } : {}),
      balanceMinor: result.balance.amountMinor,
      balanceSyncedAt: new Date(),
      healthStatus: "healthy",
      consecutiveFailures: 0,
      lastErrorCode: null,
      lastErrorAt: null,
      updatedAt: new Date(),
    })
    .where(eq(supplierAccount.id, account.id));
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "SUPPLIER_TEST_CONNECTION",
    entityType: "supplierAccount",
    entityId: account.id,
    note: account.provider,
  });
  return result;
});


/**
 * Create a MooGold USDT-TRC20 reload request. This returns a one-time
 * deposit address only; Sparkpay never signs or broadcasts the transfer.
 */
export const onCreateMooGoldReload = telefuncAction(async (input: { supplierAccountId: string; amountUsdt: string }) => {
  const { database, db, adminUserId } = await requireAdminSecure();
  const supplierAccountId = String(input?.supplierAccountId ?? "").trim();
  const amountUsdt = String(input?.amountUsdt ?? "").trim();
  if (!supplierAccountId || !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(amountUsdt) || Number(amountUsdt) <= 0) {
    appError("SUPPLIER_ACCOUNT_INPUT_INVALID");
  }
  await assertStepUp(database, adminUserId);
  const [account] = await db.select().from(supplierAccount)
    .where(and(
      eq(supplierAccount.id, supplierAccountId),
      eq(supplierAccount.provider, "moogold"),
      eq(supplierAccount.enabled, true),
    )).limit(1);
  if (!account) appError("SUPPLIER_ACCOUNT_NOT_FOUND");
  const adapter = await createSupplierAdapterFromAccount(account);
  if (!(adapter instanceof MoogoldAdapter)) appError("SUPPLIER_ACCOUNT_INPUT_INVALID");
  const result = await adapter.reloadBalance(amountUsdt);
  // Estimate the USD wallet credit in MYR for the later confirmed supplier-credit event.
  // Creating a reload request never posts an accounting entry.
  let myrEstimate: { amountMyr: number; rateToMyr: number; yearMonth: string; source: string } | null = null;
  try {
    const fx = await resolveTransactionFxRate(database, "USD", Date.now());
    myrEstimate = { amountMyr: round2(Number(result.requestedAmount) * fx.rate), rateToMyr: fx.rate, yearMonth: fx.yearMonth, source: fx.source };
  } catch {
    // Keep reload creation available if the monthly FX table has not been populated.
  }
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "MOOGOLD_CRYPTO_RELOAD_REQUEST_CREATED",
    entityType: "supplierAccount",
    entityId: account.id,
    after: {
      supplierOrderId: result.orderId,
      amount: result.amount,
      paymentMethod: result.paymentMethod,
      network: result.network,
      walletCurrency: result.walletCurrency,
      paymentAddress: result.paymentAddress,
    },
    note: "Created MooGold reload request only; no blockchain transaction was sent.",
  });
  return { ...result, myrEstimate, supplierAccountId: account.id, supplierAccountName: account.name };
});
