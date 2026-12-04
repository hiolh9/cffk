import { and, asc, eq, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { createDrizzleDb } from "@/database/drizzle";
import { sideShiftAutoReloadPolicy, sideShiftSupplierReload } from "@/database/drizzle/schema-sideshift";
import {
  order,
  orderDelivery,
  productV2,
  productSku,
  supplierAccount,
  supplierBinding,
  supplierOrder,
} from "@/database/drizzle/schema";
import { mapBuyerFormValuesToSupplier, parseBuyerFormJson } from "@/lib/buyer-form";
import { createSupplierAdapter } from "./providers/factory";
import { loadSupplierCredentials } from "./credentials";
import { enqueueOrderEvent } from "@/server/email/order-events";
import { normalizeLegacyProtocolVersion, supplierPurchaseContextSchema } from "./schema";
import { applySupplierCostToOrder } from "@/server/order/cogs";
import { getSiteSettings } from "@/server/site/public-settings";
import { isSupplierAccountFailureCode } from "./error";
import { getSupplierSkuAvailabilityFailure } from "./stock-availability";
import { getMooGoldAutoFundingShortfall, getSupplierPurchaseCoverageFailure, resolveSupplierPurchaseCost } from "./purchase-coverage";
import { processSideShiftAutoMooGoldReload } from "./sideshift-auto-reload";
import { ACTIVE_SUPPLIER_RELOAD_STATUSES } from "./sideshift-auto-reload-policy";

const RETRY_DELAY_MS = 5 * 60 * 1000;
const DEFAULT_MAX_AUTOMATIC_ATTEMPTS = 5;

async function resolveMaxAttempts(database: D1Database) {
  try {
    const db = createDrizzleDb(database);
    const [row] = await db.select({ supplierMaxAttempts: siteSetting.supplierMaxAttempts }).from(siteSetting).where(eq(siteSetting.id, 1)).limit(1);
    const n = Number(row?.supplierMaxAttempts);
    if (!Number.isFinite(n) || n < 1) return DEFAULT_MAX_AUTOMATIC_ATTEMPTS;
    return Math.min(Math.floor(n), 50);
  } catch {
    return DEFAULT_MAX_AUTOMATIC_ATTEMPTS;
  }
}

type Runtime = Record<string, unknown>;

function errorCode(cause: unknown) {
  return typeof cause === "object" && cause && "code" in cause && typeof cause.code === "string" ? cause.code : cause instanceof Error ? cause.message : "supplier_purchase_failed";
}

function isBusinessQuoteFailure(code: string) {
  return [
    "supplier_stock_insufficient",
    "supplier_sku_unavailable",
    "supplier_binding_cost_limit",
    "supplier_account_cost_limit",
    "supplier_balance_insufficient",
    "supplier_balance_currency_mismatch",
    "supplier_balance_invalid",
    "supplier_cost_limit_exceeded",
    "supplier_live_quote_invalid",
    "supplier_live_quote_exceeds_limit",
  ].includes(code);
}

async function chooseAccount(db: ReturnType<typeof createDrizzleDb>, binding: typeof supplierBinding.$inferSelect, excludedAccountId?: string | null) {
  const now = new Date();
  const candidates = await db.select().from(supplierAccount).where(and(eq(supplierAccount.provider, binding.provider), eq(supplierAccount.normalizedApiOrigin, binding.normalizedApiOrigin), eq(supplierAccount.enabled, true), or(isNull(supplierAccount.cooldownUntil), lte(supplierAccount.cooldownUntil, now)))).orderBy(asc(supplierAccount.lastSelectedAt), asc(supplierAccount.id)).limit(20);
  return candidates.find((account) => account.id !== excludedAccountId && normalizeLegacyProtocolVersion(account.provider, account.protocolVersion) === normalizeLegacyProtocolVersion(binding.provider, binding.protocolVersion)) ?? null;
}

async function markAccountSuccess(db: ReturnType<typeof createDrizzleDb>, accountId: string) {
  await db.update(supplierAccount).set({ consecutiveFailures: 0, healthStatus: "healthy", lastErrorCode: null, lastErrorAt: null, lastSelectedAt: new Date(), updatedAt: new Date() }).where(eq(supplierAccount.id, accountId));
}

async function markAccountFailure(db: ReturnType<typeof createDrizzleDb>, accountId: string, code: string) {
  const [account] = await db.select({ consecutiveFailures: supplierAccount.consecutiveFailures }).from(supplierAccount).where(eq(supplierAccount.id, accountId)).limit(1);
  const failures = (account?.consecutiveFailures ?? 0) + 1;
  await db.update(supplierAccount).set({ consecutiveFailures: failures, healthStatus: failures >= 3 ? "unhealthy" : "degraded", lastErrorCode: code, lastErrorAt: new Date(), cooldownUntil: failures >= 3 ? new Date(Date.now() + RETRY_DELAY_MS) : null, updatedAt: new Date() }).where(eq(supplierAccount.id, accountId));
}

async function failTask(database: D1Database, db: ReturnType<typeof createDrizzleDb>, id: number, code: string, terminal: boolean) {
  await db.update(supplierOrder).set({
    state: terminal ? "failed" : "uncertain",
    lastErrorCode: code,
    nextRetryAt: terminal ? null : new Date(Date.now() + RETRY_DELAY_MS),
    updatedAt: new Date(),
  }).where(and(eq(supplierOrder.id, id), ne(supplierOrder.state, "supplied")));
  const [latest] = await db.select({ state: supplierOrder.state, orderId: supplierOrder.orderId }).from(supplierOrder)
    .where(eq(supplierOrder.id, id)).limit(1);
  if (latest?.state === "supplied") return { status: "supplied" as const };
  if (terminal && latest?.orderId != null) {
    // A supplier API task may fail or be cancelled after the customer order
    // has already been delivered manually. Never overwrite that successful
    // customer fulfilment or send a contradictory DELIVERY_FAILED event.
    const failedOrder = await db.update(order).set({
      status: "FAILED",
      deliveryStatus: "FAILED",
      updatedAt: new Date(),
    }).where(and(
      eq(order.id, latest.orderId),
      eq(order.paymentStatus, "PAID"),
      eq(order.fulfillmentSourceSnapshot, "SUPPLIER"),
      ne(order.status, "CLOSED"),
      ne(order.status, "DELIVERED"),
      ne(order.deliveryStatus, "DELIVERED"),
    )).returning({ id: order.id });
    if (failedOrder.length) {
      await enqueueOrderEvent(database, {
        eventKey: `supplier-delivery-failed:${id}:${code}`,
        orderId: latest.orderId,
        scene: "DELIVERY_FAILED",
        errorMessage: code,
      });
    }
  }
  return { status: terminal ? "failed" as const : "uncertain" as const, errorCode: code };
}


const bindingSnapshotSchema = z.object({
  provider: z.enum(["acg", "dujiao_next", "moogold"]),
  normalizedApiOrigin: z.string().min(1).max(2048),
  protocolVersion: z.string().min(1).max(120),
  upstreamProductId: z.string().min(1).max(512),
  upstreamSkuId: z.string().min(1).max(512),
  upstreamProductName: z.string().optional(),
  upstreamSkuName: z.string().optional(),
  purchaseContextJson: z.string().nullable().optional(),
  referenceCostMinor: z.string().regex(/^(0|[1-9]\d*)$/),
  maxCostMinor: z.string().regex(/^(0|[1-9]\d*)$/),
});

type SupplierBindingSnapshot = z.infer<typeof bindingSnapshotSchema>;

function parseBindingSnapshot(value: string | null | undefined): SupplierBindingSnapshot | null {
  if (!value) return null;
  try {
    return bindingSnapshotSchema.parse(JSON.parse(value));
  } catch {
    return null;
  }
}

function parsePurchaseContext(value: string | null | undefined) {
  if (!value) return undefined;
  return supplierPurchaseContextSchema.parse(JSON.parse(value));
}

async function resolveSupplierCallbackUrl(database: D1Database, account: typeof supplierAccount.$inferSelect) {
  if (account.provider !== "dujiao_next") return "";
  try {
    const settings = await getSiteSettings(database);
    if (!settings.siteUrl) return "";
    const siteUrl = new URL(settings.siteUrl);
    if (siteUrl.protocol !== "https:" && siteUrl.protocol !== "http:") return "";
    return `${siteUrl.origin}/api/suppliers/dujiao-next/callback/${encodeURIComponent(account.id)}`;
  } catch {
    return "";
  }
}

async function applySupplierOrderCogs(
  database: D1Database,
  task: { orderId: number | null; selectedAccountId: string | null; totalCostMinor: string | null; currency?: string | null },
) {
  if (task.orderId == null || !task.selectedAccountId || !task.totalCostMinor) return;
  const db = createDrizzleDb(database);
  const [account] = await db.select({
    provider: supplierAccount.provider,
    currency: supplierAccount.currency,
    currencyDecimals: supplierAccount.currencyDecimals,
  }).from(supplierAccount).where(eq(supplierAccount.id, task.selectedAccountId)).limit(1);
  if (!account) throw new Error("SUPPLIER_ACCOUNT_NOT_FOUND");
  await applySupplierCostToOrder(database, {
    orderId: task.orderId,
    totalCostMinor: task.totalCostMinor,
    currency: task.currency ?? account.currency,
    currencyDecimals: account.currencyDecimals,
    provider: account.provider,
  });
}

async function persistSupplierDelivery(
  database: D1Database,
  supplierOrderId: number,
  upstreamOrderId: string,
  cards: string[],
) {
  const normalizedCards = cards.map((value) => String(value).trim()).filter(Boolean);
  if (!normalizedCards.length || normalizedCards.length > 10_000 || normalizedCards.some((value) => value.length > 64_000)) {
    throw new Error("supplier_delivery_invalid");
  }

  const db = createDrizzleDb(database);
  const [task] = await db.select().from(supplierOrder).where(eq(supplierOrder.id, supplierOrderId)).limit(1);
  if (!task || task.orderId == null) throw new Error("supplier_order_fulfillment_invalid");
  const [localOrder] = await db.select({
    paymentStatus: order.paymentStatus,
    status: order.status,
    fulfillmentSource: order.fulfillmentSourceSnapshot,
    deliveryStatus: order.deliveryStatus,
  }).from(order).where(eq(order.id, task.orderId)).limit(1);
  if (
    !localOrder
    || localOrder.paymentStatus !== "PAID"
    || localOrder.status === "CLOSED"
    || localOrder.fulfillmentSource !== "SUPPLIER"
  ) {
    throw new Error("supplier_order_fulfillment_invalid");
  }

  const attemptToken = `supplier:${supplierOrderId}:${upstreamOrderId}`;
  let [delivery] = await db.select({
    id: orderDelivery.id,
    status: orderDelivery.status,
  }).from(orderDelivery).where(eq(orderDelivery.attemptToken, attemptToken)).limit(1);
  const duplicate = Boolean(delivery);
  if (!delivery) {
    const inserted = await db.insert(orderDelivery).values({
      orderId: task.orderId,
      deliveryType: "SUPPLIER",
      attemptToken,
      contentSnapshot: JSON.stringify(normalizedCards),
      errorCode: null,
      status: "SUCCESS",
      createdAt: new Date(),
    }).onConflictDoNothing().returning({ id: orderDelivery.id, status: orderDelivery.status });
    delivery = inserted[0] ?? (await db.select({
      id: orderDelivery.id,
      status: orderDelivery.status,
    }).from(orderDelivery).where(eq(orderDelivery.attemptToken, attemptToken)).limit(1))[0];
  }
  if (!delivery || delivery.status !== "SUCCESS") throw new Error("supplier_delivery_record_failed");

  await db.update(supplierOrder).set({
    state: "supplied",
    upstreamOrderId,
    deliveryRecordId: delivery.id,
    suppliedAt: new Date(),
    lastErrorCode: null,
    lastErrorMessage: null,
    nextRetryAt: null,
    updatedAt: new Date(),
  }).where(eq(supplierOrder.id, supplierOrderId));
  await db.update(order).set({
    status: "DELIVERED",
    deliveryStatus: "DELIVERED",
    deliveredAt: new Date(),
    updatedAt: new Date(),
  }).where(and(
    eq(order.id, task.orderId),
    eq(order.paymentStatus, "PAID"),
    eq(order.fulfillmentSourceSnapshot, "SUPPLIER"),
  ));
  await enqueueOrderEvent(database, {
    eventKey: `delivery-success:supplier:${supplierOrderId}`,
    orderId: task.orderId,
    scene: "DELIVERY_SUCCESS",
  });

  try {
    await applySupplierOrderCogs(database, {
      orderId: task.orderId,
      selectedAccountId: task.selectedAccountId,
      totalCostMinor: task.totalCostMinor,
      currency: task.currency,
    });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message.slice(0, 500) : String(cause).slice(0, 500);
    await db.update(supplierOrder).set({
      lastErrorCode: "supplier_cogs_failed",
      lastErrorMessage: message,
      nextRetryAt: new Date(Date.now() + RETRY_DELAY_MS),
      updatedAt: new Date(),
    }).where(eq(supplierOrder.id, supplierOrderId));
    console.error("[supplier][accounting] failed to apply supplier COGS", { supplierOrderId, orderId: task.orderId, error: message });
  }

  return { status: "supplied" as const, duplicate };
}

export async function completeSupplierOrderFromCallback(
  database: D1Database,
  supplierOrderId: number,
  upstreamOrderId: string,
  cards: string[],
) {
  return persistSupplierDelivery(database, supplierOrderId, upstreamOrderId, cards);
}

export async function processSupplierOrder(database: D1Database, supplierOrderId: number, runtime: Runtime = {}) {
  const db = createDrizzleDb(database);
  const [task] = await db.select().from(supplierOrder).where(eq(supplierOrder.id, supplierOrderId)).limit(1);
  if (!task) return { status: "failed" as const, errorCode: "supplier_order_not_found" };
  if (task.state === "supplied") {
    if (task.lastErrorCode !== "supplier_cogs_failed") return { status: "supplied" as const };
    try {
      await applySupplierOrderCogs(database, {
        orderId: task.orderId,
        selectedAccountId: task.selectedAccountId,
        totalCostMinor: task.totalCostMinor,
        currency: task.currency,
      });
      await db.update(supplierOrder).set({ lastErrorCode: null, lastErrorMessage: null, nextRetryAt: null, updatedAt: new Date() })
        .where(eq(supplierOrder.id, task.id));
    } catch (cause) {
      await db.update(supplierOrder).set({
        lastErrorCode: "supplier_cogs_failed",
        lastErrorMessage: cause instanceof Error ? cause.message.slice(0, 500) : String(cause).slice(0, 500),
        nextRetryAt: new Date(Date.now() + RETRY_DELAY_MS),
        updatedAt: new Date(),
      }).where(eq(supplierOrder.id, task.id));
      console.error("[supplier][accounting] COGS retry failed", {
        supplierOrderId: task.id,
        orderId: task.orderId,
        error: cause instanceof Error ? cause.message : String(cause),
      });
    }
    return { status: "supplied" as const };
  }
  if (task.state === "refunded" || task.state === "failed") {
    return { status: task.state as "failed" | "refunded" };
  }

  if (task.orderId != null) {
    const [parentOrder] = await db.select({
      fulfillmentMode: order.fulfillmentModeSnapshot,
    }).from(order).where(eq(order.id, task.orderId)).limit(1);
    if (parentOrder?.fulfillmentMode === "MANUAL") {
      // Also guard manual overrides that are retried from the supplier-order admin page.
      await db.update(supplierOrder).set({
        state: "failed",
        lastErrorCode: "manual_fulfilment_override",
        lastErrorMessage: "Automatic processing is disabled because the order is assigned to manual fulfilment.",
        nextRetryAt: null,
        updatedAt: new Date(),
      }).where(and(
        eq(supplierOrder.id, task.id),
        ne(supplierOrder.state, "supplied"),
        ne(supplierOrder.state, "refunded"),
      ));
      return { status: "failed" as const, errorCode: "manual_fulfilment_override" };
    }
  }

  try {
    const { getOpsKillSwitches } = await import("@/server/ops/kill-switch");
    const switches = await getOpsKillSwitches(database);
    const isReadOnlyReconciliation =
      Boolean(task.upstreamOrderId) ||
      ["processing", "submitting", "uncertain"].includes(task.state);
    if (!switches.autoFulfillEnabled && !isReadOnlyReconciliation) {
      // The kill switch blocks new purchases. It must not block read-only
      // reconciliation of a request that may already have reached a supplier.
      await db.update(supplierOrder).set({
        lastErrorCode: "auto_fulfill_paused",
        nextRetryAt: new Date(Date.now() + RETRY_DELAY_MS),
        updatedAt: new Date(),
      }).where(and(eq(supplierOrder.id, task.id), ne(supplierOrder.state, "supplied")));
      return { status: "pending" as const, errorCode: "auto_fulfill_paused" };
    }
  } catch {
    // Preserve the existing fail-open behavior if the ops kill-switch cannot be read.
  }

  let customerPaidAmountMinor: number | null = null;
  let customerPaymentProvider: string | null = null;
  if (task.orderId != null) {
    const [paidOrder] = await db
      .select({ paymentStatus: order.paymentStatus, status: order.status, amount: order.amount, orderNo: order.orderNo, paymentProvider: order.paymentProvider })
      .from(order)
      .where(eq(order.id, task.orderId))
      .limit(1);
    if (!paidOrder || paidOrder.paymentStatus !== "PAID") {
      return failTask(database, db, task.id, "order_not_paid", true);
    }
    customerPaidAmountMinor = Number(paidOrder.amount ?? 0);
    customerPaymentProvider = paidOrder.paymentProvider;
    try {
      const { getReviewOrderAmountCents } = await import("@/server/ops/risk-limits");
      const reviewCents = await getReviewOrderAmountCents(database);
      const amount = Number(paidOrder.amount ?? 0);
      if (reviewCents > 0 && Number.isFinite(amount) && amount >= reviewCents) {
        await db.update(supplierOrder).set({
          nextRetryAt: new Date(Date.now() + 6 * 60 * 60_000),
          updatedAt: new Date(),
        }).where(eq(supplierOrder.id, task.id));
        try {
          const { alertManualReviewHold } = await import("@/server/ops/ops-alert");
          await alertManualReviewHold(database, {
            orderNo: String(paidOrder.orderNo ?? task.orderId),
            amountCents: amount,
            thresholdCents: reviewCents,
          });
        } catch {
          /* alert best-effort */
        }
        return { status: "pending" as const, errorCode: "manual_review_required" };
      }
    } catch {
      /* missing risk-limit config: continue normal fulfill */
    }
    try {
      const { getStoredUserRiskScore, getBehaviorReviewThreshold } = await import("@/server/ops/behavior-score");
      const [owner] = await db.select({ ownerUserId: order.ownerUserId }).from(order).where(eq(order.id, task.orderId)).limit(1);
      if (owner?.ownerUserId) {
        const score = await getStoredUserRiskScore(database, owner.ownerUserId);
        const threshold = await getBehaviorReviewThreshold(database);
        if (threshold > 0 && score >= threshold) {
          await db.update(supplierOrder).set({
            nextRetryAt: new Date(Date.now() + 6 * 60 * 60_000),
            updatedAt: new Date(),
          }).where(eq(supplierOrder.id, task.id));
          return { status: "pending" as const, errorCode: "behavior_review_hold" };
        }
      }
    } catch {
      /* behavior score optional */
    }
  }

  const snapshot = parseBindingSnapshot(task.bindingSnapshotJson);
  if (!snapshot) return failTask(database, db, task.id, "supplier_binding_snapshot_invalid", true);

  const [binding] = await db.select().from(supplierBinding).where(eq(supplierBinding.id, task.supplierBindingId!)).limit(1);
  if (!binding) return failTask(database, db, task.id, "supplier_binding_missing", true);
  const sourceBinding = {
    ...binding,
    provider: snapshot.provider,
    normalizedApiOrigin: snapshot.normalizedApiOrigin,
    protocolVersion: snapshot.protocolVersion,
    upstreamProductId: snapshot.upstreamProductId,
    upstreamSkuId: snapshot.upstreamSkuId,
    referenceCostMinor: snapshot.referenceCostMinor,
    maxCostMinor: snapshot.maxCostMinor,
    purchaseContextJson: snapshot.purchaseContextJson ?? binding.purchaseContextJson,
  };

  let account = task.selectedAccountId
    ? (await db.select().from(supplierAccount).where(eq(supplierAccount.id, task.selectedAccountId)).limit(1))[0]
    : null;
  if (!account) {
    account = await chooseAccount(db, sourceBinding, null);
    if (!account) {
      await db.update(supplierOrder).set({
        state: "pending",
        nextRetryAt: new Date(Date.now() + RETRY_DELAY_MS),
        lastErrorCode: "supplier_account_unavailable",
        updatedAt: new Date(),
      }).where(and(eq(supplierOrder.id, task.id), ne(supplierOrder.state, "supplied")));
      return { status: "pending" as const, errorCode: "supplier_account_unavailable" };
    }
  }
  if (
    account.provider !== snapshot.provider
    || account.normalizedApiOrigin !== snapshot.normalizedApiOrigin
    || normalizeLegacyProtocolVersion(account.provider, account.protocolVersion) !== normalizeLegacyProtocolVersion(snapshot.provider, snapshot.protocolVersion)
  ) {
    return failTask(database, db, task.id, "supplier_account_source_mismatch", true);
  }

  // Do not spend a newly credited MooGold balance until the corresponding
  // SideShift deposit has been reconciled into Supplier Prepaid. Otherwise a
  // supplier debit between the before/after balance reads would understate the
  // reload credit recorded by the ledger.
  if (account.provider === "moogold" && task.state === "pending" && !task.upstreamOrderId && !task.providerRequestNo) {
    const [unreconciledReload] = await db.select({
      reloadId: sideShiftSupplierReload.reloadId,
      status: sideShiftSupplierReload.status,
    }).from(sideShiftSupplierReload).where(and(
      eq(sideShiftSupplierReload.supplierAccountId, account.id),
      inArray(sideShiftSupplierReload.status, [...ACTIVE_SUPPLIER_RELOAD_STATUSES]),
    )).limit(1);
    if (unreconciledReload) {
      const errorCode = "supplier_prepaid_reload_reconciliation_pending";
      await db.update(supplierOrder).set({
        state: "pending",
        nextRetryAt: new Date(Date.now() + 60_000),
        lastErrorCode: errorCode,
        lastErrorMessage: "Waiting for MooGold reload " + unreconciledReload.reloadId + " to be reconciled before supplier submission.",
        updatedAt: new Date(),
      }).where(and(
        eq(supplierOrder.id, task.id),
        eq(supplierOrder.state, "pending"),
        isNull(supplierOrder.upstreamOrderId),
      ));
      return { status: "pending" as const, errorCode };
    }
  }

  let adapter;
  try {
    adapter = createSupplierAdapter({
      provider: account.provider,
      protocolVersion: normalizeLegacyProtocolVersion(account.provider, account.protocolVersion),
      baseUrl: account.baseUrl,
      credentials: await loadSupplierCredentials(account.credentialsJson),
      currency: account.currency,
      currencyDecimals: account.currencyDecimals,
      fixieUrl: typeof runtime.FIXIE_URL === "string" ? runtime.FIXIE_URL : undefined,
    });
  } catch (cause) {
    await markAccountFailure(db, account.id, errorCode(cause));
    return failTask(database, db, task.id, errorCode(cause), true);
  }

  const requestNo = task.providerRequestNo ?? `cffk-${task.id}-${Date.now()}`;
  let totalCostForCogs = task.totalCostMinor;
  let currencyForCogs = task.currency;
  let fallbackPurchaseContext;
  try {
    fallbackPurchaseContext = parsePurchaseContext(sourceBinding.purchaseContextJson);
  } catch {
    return failTask(database, db, task.id, "supplier_binding_snapshot_invalid", true);
  }
  const buyerFields: Record<string, string> = {};
  if (task.orderId != null) {
   const [orderSnapshot] = await db
  .select({
    productId: order.productId,
    productSkuId: order.productSkuId,
    buyerFormValuesJson: order.buyerFormValuesJson,
  })
  .from(order)
  .where(eq(order.id, task.orderId))
  .limit(1);
    if (orderSnapshot?.productId && orderSnapshot.buyerFormValuesJson) {
      const [productSnapshot] = await db
  .select({
    buyerFormJson: productV2.buyerFormJson,
  })
  .from(productV2)
  .where(eq(productV2.id, orderSnapshot.productId))
  .limit(1);

if (!productSnapshot) {
  return failTask(
    database,
    db,
    task.id,
    "buyer_form_definition_missing",
    true,
  );
}

const [skuSnapshot] = orderSnapshot.productSkuId
  ? await db
      .select({
        buyerFormJson: productSku.buyerFormJson,
      })
      .from(productSku)
      .where(eq(productSku.id, orderSnapshot.productSkuId))
      .limit(1)
  : [];

const buyerFormJson = skuSnapshot?.buyerFormJson?.trim()
  ? skuSnapshot.buyerFormJson
  : productSnapshot.buyerFormJson;

try {
  const values = JSON.parse(
    orderSnapshot.buyerFormValuesJson,
  ) as Record<string, string>;

  Object.assign(
    buyerFields,
    mapBuyerFormValuesToSupplier(
      parseBuyerFormJson(buyerFormJson),
      values,
    ),
  );
} catch {
  return failTask(
    database,
    db,
    task.id,
    "buyer_form_values_invalid",
    true,
  );
}
    }
  }

  let submitRequestStarted = false;
  let autoFundingRequiredBalanceMinor: number | null = null;
  try {
    let result: Awaited<ReturnType<typeof adapter.submitOrder>>;
    let purchaseContext = fallbackPurchaseContext;

    // Once a supplier submission may have started, never submit it again.
    // MooGold supports lookup by the partnerOrderId persisted as providerRequestNo,
    // so it can be safely reconciled even when its own order_id was lost.
    if (task.upstreamOrderId || ["processing", "submitting", "uncertain"].includes(task.state)) {
      if (!task.upstreamOrderId) {
        if (sourceBinding.provider === "moogold" && task.providerRequestNo) {
          result = await adapter.reconcileOrder({
            upstreamOrderId: null,
            skuId: sourceBinding.upstreamSkuId,
            quantity: task.quantity,
            requestNo: task.providerRequestNo,
            callbackUrl: "",
            traceId: task.providerRequestNo,
            purchaseContext,
          });
        } else {
          const errorCode = task.lastErrorCode || "supplier_submission_uncertain_no_order_id";
          await db.update(supplierOrder).set({
            state: "uncertain",
            lastErrorCode: errorCode,
            nextRetryAt: new Date(Date.now() + 30 * 60_000),
            updatedAt: new Date(),
          }).where(eq(supplierOrder.id, task.id));
          return { status: "uncertain" as const, errorCode };
        }
      } else {
        result = await adapter.reconcileOrder({
          upstreamOrderId: task.upstreamOrderId,
          skuId: sourceBinding.upstreamSkuId,
          quantity: task.quantity,
          requestNo,
          callbackUrl: "",
          traceId: requestNo,
          purchaseContext,
        });
      }
    } else {
      const [connection, remoteSku] = await Promise.all([
        adapter.testConnection(),
        adapter.getSku(sourceBinding.upstreamProductId, sourceBinding.upstreamSkuId),
      ]);
      const availabilityFailure = getSupplierSkuAvailabilityFailure(remoteSku, task.quantity);
      if (availabilityFailure) {
        throw new Error(availabilityFailure === "SUPPLIER_SKU_UNAVAILABLE"
          ? "supplier_sku_unavailable"
          : "supplier_stock_insufficient");
      }
      purchaseContext = remoteSku.purchaseContext ?? purchaseContext;

      const liveQuote = adapter.quote
        ? await adapter.quote({ skuId: sourceBinding.upstreamSkuId, quantity: task.quantity, purchaseContext })
        : null;
      const purchaseCost = resolveSupplierPurchaseCost({
        quote: liveQuote,
        fallbackUnitCostMinor: remoteSku.costMinor,
        quantity: task.quantity,
      });
      if (!purchaseCost) throw new Error("supplier_live_quote_invalid");
      const { unitCostMinor, totalCostMinor } = purchaseCost;
      const coverageFailure = getSupplierPurchaseCoverageFailure({
        accountCurrency: account.currency,
        balanceCurrency: connection.balance.currency,
        balanceMinor: connection.balance.amountMinor,
        reserveBalanceMinor: account.reserveBalanceMinor,
        unitCostMinor,
        totalCostMinor,
        bindingMaxCostMinor: sourceBinding.maxCostMinor,
        accountMaxOrderCostMinor: account.maxOrderCostMinor,
      });
      if (coverageFailure) {
        if (coverageFailure === "SUPPLIER_BALANCE_INSUFFICIENT" && account.provider === "moogold" && customerPaymentProvider === "PAYMEGATE" && customerPaidAmountMinor !== null && customerPaidAmountMinor > 0) {
          const [autoReloadPolicy] = await db.select().from(sideShiftAutoReloadPolicy)
            .where(eq(sideShiftAutoReloadPolicy.policyId, "moogold")).limit(1);
          const shortfall = getMooGoldAutoFundingShortfall({
            provider: account.provider,
            paymentProvider: customerPaymentProvider ?? "",
            coverageFailure,
            balanceMinor: connection.balance.amountMinor,
            reserveBalanceMinor: account.reserveBalanceMinor,
            totalCostMinor,
            accountCurrency: account.currency,
            balanceCurrency: connection.balance.currency,
            policy: autoReloadPolicy ?? null,
          });
          if (shortfall) {
            const requiredBalance = BigInt(totalCostMinor) + BigInt(account.reserveBalanceMinor);
            if (requiredBalance <= BigInt(Number.MAX_SAFE_INTEGER)) {
              autoFundingRequiredBalanceMinor = Number(requiredBalance);
            }
          }
        }
        throw new Error(coverageFailure.toLowerCase());
      }

      totalCostForCogs = totalCostMinor;
      currencyForCogs = account.currency;
      const now = new Date();
      await db.update(supplierAccount).set({
        balanceMinor: connection.balance.amountMinor,
        balanceSyncedAt: now,
        healthStatus: "healthy",
        consecutiveFailures: 0,
        lastErrorCode: null,
        lastErrorAt: null,
        lastSelectedAt: now,
        updatedAt: now,
      }).where(eq(supplierAccount.id, account.id));
      await db.update(supplierBinding).set({
        referenceCostMinor: unitCostMinor,
        stockQuantity: remoteSku.stockQuantity,
        remoteStatus: remoteSku.active ? "active" : "inactive",
        purchaseContextJson: purchaseContext ? JSON.stringify(purchaseContext) : null,
        lastSyncedAt: now,
        lastErrorCode: null,
        updatedAt: now,
      }).where(eq(supplierBinding.id, binding.id));

      const claimed = await db.update(supplierOrder).set({
        selectedAccountId: account.id,
        selectedCredentialsRevision: account.credentialsRevision,
        providerRequestNo: requestNo,
        quotedUnitCostMinor: unitCostMinor,
        totalCostMinor,
        currency: account.currency,
        state: "submitting",
        attemptCount: task.attemptCount + 1,
        submittedAt: now,
        lastErrorCode: null,
        lastErrorMessage: null,
        updatedAt: now,
      }).where(and(
        eq(supplierOrder.id, task.id),
        eq(supplierOrder.state, "pending"),
        isNull(supplierOrder.upstreamOrderId),
      )).returning({ id: supplierOrder.id });
      if (!claimed.length) {
        const [latest] = await db.select({ state: supplierOrder.state }).from(supplierOrder)
          .where(eq(supplierOrder.id, task.id)).limit(1);
        return latest?.state === "supplied"
          ? { status: "supplied" as const }
          : { status: "pending" as const, errorCode: "supplier_order_claimed_elsewhere" };
      }

      submitRequestStarted = true;
      result = await adapter.submitOrder({
        skuId: sourceBinding.upstreamSkuId,
        quantity: task.quantity,
        requestNo,
        callbackUrl: await resolveSupplierCallbackUrl(database, account),
        traceId: requestNo,
        purchaseContext,
        fields: buyerFields,
      });
    }

    if (result.status === "supplied") {
      await markAccountSuccess(db, account.id);
      return persistSupplierDelivery(database, task.id, result.upstreamOrderId, result.cards);
    }
    if (result.status === "definitively_failed") {
      await markAccountFailure(db, account.id, result.errorCode ?? "supplier_order_failed");
      return failTask(database, db, task.id, result.errorCode ?? "supplier_order_failed", true);
    }
    const nextState = result.status === "uncertain" ? "uncertain" : "processing";
    await db.update(supplierOrder).set({
      state: nextState,
      upstreamOrderId: result.upstreamOrderId,
      lastErrorCode: result.status === "uncertain" ? result.errorCode : null,
      lastErrorMessage: result.status === "uncertain" ? result.errorCode : null,
      nextRetryAt: new Date(Date.now() + (
        result.status === "uncertain" && !result.upstreamOrderId ? 30 * 60_000 : RETRY_DELAY_MS
      )),
      updatedAt: new Date(),
    }).where(and(
      eq(supplierOrder.id, task.id),
      ne(supplierOrder.state, "supplied"),
    ));
    const [latest] = await db.select({ state: supplierOrder.state }).from(supplierOrder)
      .where(eq(supplierOrder.id, task.id)).limit(1);
    if (latest?.state === "supplied") return { status: "supplied" as const };
    // A supplier order ID confirms that the upstream purchase was accepted.
    // Record its COGS even while delivery is still processing; the helper is
    // idempotent so repeated reconciliation does not duplicate the accounting entry.
    if (result.upstreamOrderId) {
      await applySupplierOrderCogs(database, {
        orderId: task.orderId,
        selectedAccountId: account.id,
        totalCostMinor: totalCostForCogs,
        currency: currencyForCogs,
      });
    }
    return result.status === "uncertain"
      ? { status: "uncertain" as const, errorCode: result.errorCode }
      : { status: "processing" as const };
  } catch (cause) {
    const code = errorCode(cause);
    if (isSupplierAccountFailureCode(code)) {
      await markAccountFailure(db, account.id, code);
    }
    if (submitRequestStarted || task.upstreamOrderId) {
      return failTask(database, db, task.id, code, false);
    }
    if (code === "supplier_balance_insufficient"
      && account.provider === "moogold"
      && autoFundingRequiredBalanceMinor !== null
      && task.state === "pending") {
      let reloadOutcome = "not-attempted";
      try {
        const reload = await processSideShiftAutoMooGoldReload(
          database,
          runtime,
          new Date(),
          autoFundingRequiredBalanceMinor,
        );
        reloadOutcome = reload.triggered > 0
          ? "triggered:" + (reload.transferStatus ?? "unknown")
          : "skipped:" + (reload.skipped ?? "unknown");
      } catch (reloadCause) {
        reloadOutcome = "error:" + errorCode(reloadCause);
      }
      await db.update(supplierOrder).set({
        state: "pending",
        nextRetryAt: new Date(Date.now() + 60_000),
        lastErrorCode: "supplier_balance_insufficient_auto_funding_pending",
        lastErrorMessage: reloadOutcome.slice(0, 500),
        updatedAt: new Date(),
      }).where(and(
        eq(supplierOrder.id, task.id),
        eq(supplierOrder.state, "pending"),
        isNull(supplierOrder.upstreamOrderId),
      ));
      return { status: "pending" as const, errorCode: "supplier_balance_insufficient_auto_funding_pending" };
    }
    if (isBusinessQuoteFailure(code)) {
      return failTask(database, db, task.id, code, true);
    }
    await db.update(supplierOrder).set({
      state: "pending",
      nextRetryAt: new Date(Date.now() + RETRY_DELAY_MS),
      lastErrorCode: code,
      updatedAt: new Date(),
    }).where(and(eq(supplierOrder.id, task.id), ne(supplierOrder.state, "supplied")));
    return { status: "pending" as const, errorCode: code };
  }
}

export async function processPendingSupplierOrders(database: D1Database, runtime: Runtime) {

  const db = createDrizzleDb(database);
  const now = new Date();
  const pending = await db.select({ id: supplierOrder.id }).from(supplierOrder).where(and(
    or(
      eq(supplierOrder.state, "pending"),
      eq(supplierOrder.state, "processing"),
      eq(supplierOrder.state, "submitting"),
      eq(supplierOrder.state, "uncertain"),
      and(eq(supplierOrder.state, "supplied"), eq(supplierOrder.lastErrorCode, "supplier_cogs_failed")),
    ),
    or(isNull(supplierOrder.nextRetryAt), lte(supplierOrder.nextRetryAt, now)),
  )).orderBy(asc(supplierOrder.id)).limit(20);
  const results = [];
  for (const row of pending) {
    try {
      results.push(await processSupplierOrder(database, row.id, runtime));
    } catch {
      results.push({ status: "failed" as const });
    }
  }
  return { processed: results.length, failed: results.filter((item) => item.status === "failed").length };
}
