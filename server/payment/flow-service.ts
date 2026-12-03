import { and, count, eq, isNull } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { card, order, productSku, siteSetting } from "@/database/drizzle/schema";
import { appError } from "@/lib/app-error";
import { resolveCheckoutContextFromRequest } from "@/server/currency/resolve";
import { parseRegionalPricesJson } from "@/lib/currency";
import { isJsonFormEmail } from "@/lib/json-form-values";
import { getHitpayRegionMethodByChannel } from "@/lib/region/hitpay";
import { normalizeOrderEmail } from "@/lib/local-orders";
import { reportUnexpectedServerError } from "@/server/error-handling";
import { enqueueOrderEvent } from "@/server/email/order-events";
import { closePendingOrder, confirmOrderPayment, createOrder, type CreateOrderInput } from "@/server/order/service";
import { getEnabledPaymentProvider } from "./config";
import { getSiteSettings } from "@/server/site/public-settings";
import { getProviderDefinition, resolvePaymentUrls } from "./registry";
import { PaymentLogService } from "./log-service";
import { paymentRepository } from "./repository";
import type { PaymentCreateInput, PaymentCreateResult } from "./types";
import type { PaymentChannel, PaymentProviderKind } from "./registry";

type CheckoutRequestContext = {
  request?: Request & { cf?: { country?: string } };
};

function safePaymentCreateError(cause: unknown) {
  if (!(cause instanceof Error)) return "PAYMENT_CREATE_FAILED";
  if (/^[A-Z][A-Z0-9_:-]+$/.test(cause.message) && cause.message.length <= 120) return cause.message;
  const name = cause.name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
  const detail = cause.message.replace(/https?:\/\/[^\s]+/gi, "[url]").replace(/[A-Za-z0-9_-]{32,}/g, "[token]").replace(/\s+/g, " ").trim().slice(0, 100);
  return name ? `PAYMENT_RUNTIME_${name}${detail ? `:${detail}` : ""}` : "PAYMENT_CREATE_FAILED";
}

function paymentReturnUrl(value: unknown, orderNo: string) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const url = new URL(raw);
  url.search = "";
  url.hash = "";
  url.searchParams.set("orderNo", orderNo);
  return url.toString();
}

async function resolveHitpayFeeQuote(
  database: D1Database,
  input: PaymentCreateInput,
  requestContext: CheckoutRequestContext,
) {
  if (input.paymentProvider !== "HITPAY") return undefined;
  const channel = String(input.paymentChannel ?? "");
  const hitpayMethod = getHitpayRegionMethodByChannel(channel);
  if (!hitpayMethod) appError("PAYMENT_CHANNEL_INVALID");

  const db = createDrizzleDb(database);
  const [settings] = await db
    .select({ regionsConfigJson: siteSetting.regionsConfigJson })
    .from(siteSetting)
    .where(eq(siteSetting.id, 1))
    .limit(1);

  const checkout = resolveCheckoutContextFromRequest({
    request: requestContext.request,
    regionsConfigJson: settings?.regionsConfigJson ?? null,
  });
  const currency = String(input.currency || checkout.currency).toUpperCase();
  const isConfiguredFallback = checkout.region.priceFallback !== "HIDE"
    && currency === checkout.region.priceFallback;
  if (currency !== checkout.currency && !isConfiguredFallback) appError("PAYMENT_CURRENCY_NOT_AVAILABLE");
  if (currency !== "MYR" || hitpayMethod.currency !== currency) appError("HITPAY_CURRENCY_NOT_SUPPORTED");
  if (!checkout.region.paymentMethodKeys.includes(hitpayMethod.key)) appError("PAYMENT_METHOD_NOT_AVAILABLE");

  const method = checkout.config.paymentMethods.find((candidate) =>
    candidate.key === hitpayMethod.key
    && candidate.enabled
    && candidate.chargeCurrency === currency
    && (!candidate.regionCodes?.length || candidate.regionCodes.includes(checkout.region.code)),
  );
  if (!method) appError("PAYMENT_METHOD_NOT_AVAILABLE");
  // BNM/card-scheme restrictions: do not let a JSON edit turn a Malaysian card
  // payment into a customer surcharge. Keep card costs merchant-borne.
  if (channel === "card" && method.feeBearer === "CUSTOMER") appError("REGION_CARD_SURCHARGE_NOT_ALLOWED");
  return method;
}

function orderAccess(ownerUserId: string | null, email?: string) {
  const normalizedEmail = normalizeOrderEmail(email ?? "");
  if (normalizedEmail) {
    return and(
      isNull(order.ownerUserId),
      eq(order.contactType, "EMAIL"),
      eq(order.contactEmailNormalized, normalizedEmail),
    );
  }
  return ownerUserId ? eq(order.ownerUserId, ownerUserId) : null;
}

export class PaymentFlowService {
  constructor(private readonly database: D1Database, private readonly runtime: Record<string, unknown> = {}) {}

  async create(input: PaymentCreateInput, ownerUserId: string | null): Promise<PaymentCreateResult> {
    const definition = getProviderDefinition(input.paymentProvider);
    if (!definition) appError("PAYMENT_PROVIDER_NOT_AVAILABLE");
    const provider = await getEnabledPaymentProvider(this.database, input.paymentProvider);
    if (!provider) appError("PAYMENT_PROVIDER_NOT_AVAILABLE");
    const channel = input.paymentChannel ?? provider.channels[0];
    if (provider.channels.length > 0 && (!channel || !provider.channels.includes(channel))) appError("PAYMENT_CHANNEL_INVALID");

    let unitPriceOverrideMinor: number | undefined;
    if (provider.provider === "PAYMEGATE") {
      const paymentCurrency = String(input.currency || "MYR").toUpperCase();
      const paymegateConfig = JSON.parse(provider.configJson) as { currencies?: unknown };
      if (!Array.isArray(paymegateConfig.currencies) || !paymegateConfig.currencies.includes(paymentCurrency)) {
        appError("PAYMEGATE_CURRENCY_NOT_SUPPORTED");
      }
      if (input.contactType !== "EMAIL" || !isJsonFormEmail(String(input.contactValue ?? "").trim())) {
        appError("PAYMEGATE_EMAIL_REQUIRED");
      }

      const requestContext = this.runtime as CheckoutRequestContext;
      const [settings] = await createDrizzleDb(this.database)
        .select({ regionsConfigJson: siteSetting.regionsConfigJson, defaultCurrency: siteSetting.defaultCurrency })
        .from(siteSetting)
        .where(eq(siteSetting.id, 1))
        .limit(1);
      const checkout = resolveCheckoutContextFromRequest({
        request: requestContext.request,
        regionsConfigJson: settings?.regionsConfigJson ?? null,
      });
      const isConfiguredFallback = checkout.region.priceFallback !== "HIDE"
        && paymentCurrency === checkout.region.priceFallback;
      if (paymentCurrency !== checkout.currency && !isConfiguredFallback) {
        appError("PAYMEGATE_CURRENCY_NOT_AVAILABLE");
      }

      const [skuPrice] = await createDrizzleDb(this.database)
        .select({ price: productSku.price, regionalPricesJson: productSku.regionalPricesJson })
        .from(productSku)
        .where(and(eq(productSku.id, input.productSkuId), eq(productSku.productId, input.productId), eq(productSku.status, "ACTIVE")))
        .limit(1);
      if (!skuPrice) appError("PRODUCT_SKU_NOT_AVAILABLE");
      const baseCurrency = String(settings?.defaultCurrency || "MYR").toUpperCase();
      const regionalPrices = parseRegionalPricesJson(skuPrice.regionalPricesJson);
      unitPriceOverrideMinor = paymentCurrency === baseCurrency
        ? skuPrice.price
        : regionalPrices[paymentCurrency as keyof typeof regionalPrices];
      if (!Number.isSafeInteger(unitPriceOverrideMinor) || (unitPriceOverrideMinor ?? 0) <= 0) {
        appError("PAYMEGATE_REGIONAL_PRICE_REQUIRED");
      }
      input = { ...input, currency: paymentCurrency };
    }

    const paymentFeeQuote = await resolveHitpayFeeQuote(
      this.database,
      { ...input, paymentChannel: channel },
      this.runtime as CheckoutRequestContext,
    );
    {
      const { createDrizzleDb } = await import("@/database/drizzle");
      const { eq } = await import("drizzle-orm");
      const { productSku } = await import("@/database/drizzle/schema");
      const { enforceOrderRiskLimits } = await import("@/server/ops/risk-limits");
      const db = createDrizzleDb(this.database);
      const skuId = Number((input as { productSkuId?: number }).productSkuId);
      const qty = Number((input as { quantity?: number }).quantity) || 1;
      if (Number.isFinite(skuId) && skuId > 0) {
        const [sku] = await db.select({ price: productSku.price }).from(productSku).where(eq(productSku.id, skuId)).limit(1);
        if (sku) {
          const baseAmount = Math.max(0, (unitPriceOverrideMinor ?? Number(sku.price)) * qty);
          const customerFee = paymentFeeQuote?.feeBearer === "CUSTOMER"
            ? paymentFeeQuote.pricingMode === "ADD_PERCENT" || paymentFeeQuote.pricingMode === "ADD_PERCENT_FIXED"
              ? Math.ceil((baseAmount * Math.max(0, Math.floor(paymentFeeQuote.percentBps ?? 0))) / 10_000)
                + (paymentFeeQuote.pricingMode === "ADD_PERCENT_FIXED" ? Math.max(0, Math.floor(paymentFeeQuote.fixedMinor ?? 0)) : 0)
              : paymentFeeQuote.pricingMode === "ADD_FIXED"
                ? Math.max(0, Math.floor(paymentFeeQuote.fixedMinor ?? 0))
                : 0
            : 0;
          await enforceOrderRiskLimits(this.database, {
            ownerUserId,
            amountCents: baseAmount + customerFee,
          });
        }
      }
    }
    const created = await createOrder(this.database, { ...input, paymentChannel: channel, paymentFeeQuote, ...(unitPriceOverrideMinor !== undefined ? { unitPriceOverrideMinor } : {}), allowPendingPayment: true } as CreateOrderInput, ownerUserId);
    if (input.formValues && typeof input.formValues === "object" && Object.keys(input.formValues).length) {
  try {
    await this.database
      .prepare("UPDATE `order` SET buyerFormValuesJson = ? WHERE orderNo = ?")
      .bind(JSON.stringify(input.formValues), created.orderNo)
      .run();
  } catch { /* 0020 未跑时忽略 */ }
}
    const logs = new PaymentLogService(this.database);
    if (created.amount === 0) {
      try {
        const outcome = await this.confirm(created.orderNo, "ZERO_AMOUNT");
        if (outcome !== "CONFIRMED" && outcome !== "ALREADY_PAID" && outcome !== "DELIVERY_PENDING") {
          appError(outcome === "DELIVERY_FAILED" ? "SUPPLIER_PURCHASE_UNAVAILABLE" : "PAYMENT_CONFIRM_FAILED");
        }
        return { ...created, payment: null, paymentStatus: "PAID" };
      } catch (cause) {
        await closePendingOrder(this.database, created.id).catch((closeCause) => reportUnexpectedServerError("payment-close-zero-order-failed", closeCause, { orderId: created.id, orderNo: created.orderNo }));
        throw cause;
      }
    }
    const repository = paymentRepository(this.database);
    const attemptId = await repository.createAttempt({ orderId: created.id, provider: provider.provider, channel });
    if (attemptId === null) {
      await closePendingOrder(this.database, created.id).catch((cause) => reportUnexpectedServerError("payment-attempt-create-close-failed", cause, { orderId: created.id, orderNo: created.orderNo }));
      appError("PAYMENT_CREATE_FAILED");
    }
    try {
      const config = JSON.parse(provider.configJson) as Record<string, unknown>;
      const site = await getSiteSettings(this.database);
      const urls = resolvePaymentUrls(provider.provider, site.siteUrl, config);
      const adapter = definition.createAdapter(config);
      const result = await adapter.create({ orderNo: created.orderNo, amount: created.amount, subject: `订单 ${created.orderNo}`, email: input.contactType === "EMAIL" ? input.contactValue : undefined, channel, currency: String(input.currency || "MYR").toUpperCase(), notifyUrl: urls.notifyUrl, returnUrl: paymentReturnUrl(urls.returnUrl, created.orderNo) });
      await repository.completeAttempt(attemptId, result.paymentOrderNo);
      await logs.writeBestEffort({ orderId: created.id, provider: provider.provider, orderNo: created.orderNo, paymentOrderNo: result.paymentOrderNo, eventType: "CREATE", verifyStatus: "PENDING", payload: result });
      return { ...created, payment: result };
    } catch (cause) {
      reportUnexpectedServerError("payment-create", cause, { orderId: created.id, orderNo: created.orderNo, provider: provider.provider });
      await repository.failAttempt(attemptId).catch(() => undefined);
      await logs.writeBestEffort({ orderId: created.id, provider: provider.provider, orderNo: created.orderNo, eventType: "CREATE_FAILED", verifyStatus: "FAILED", message: safePaymentCreateError(cause), payload: { error: safePaymentCreateError(cause) } });
      await closePendingOrder(this.database, created.id).catch((closeCause) => reportUnexpectedServerError("payment-close-failed-order", closeCause, { orderId: created.id, orderNo: created.orderNo }));
      appError("PAYMENT_CREATE_FAILED");
    }
  }

  async resume(orderNo: string, ownerUserId: string | null, email?: string): Promise<PaymentCreateResult> {
    const access = orderAccess(ownerUserId, email);
    if (!orderNo.trim() || !access) appError("ORDER_NOT_FOUND");
    const db = createDrizzleDb(this.database);
    const [record] = await db
      .select({ id: order.id, orderNo: order.orderNo, amount: order.amount, quantity: order.quantity, productId: order.productId, productSkuId: order.productSkuId, deliveryType: order.deliveryTypeSnapshot, physicalStockReserved: order.physicalStockReserved, paymentProvider: order.paymentProvider, paymentChannel: order.paymentChannel, currency: order.currency })
      .from(order)
      .where(and(eq(order.orderNo, orderNo.trim()), access, eq(order.status, "PENDING"), eq(order.paymentStatus, "UNPAID")))
      .limit(1);
    if (!record) appError("ORDER_NOT_FOUND");

    if (record.deliveryType === "CARD_AUTO") {
      if (record.productSkuId === null) appError("PRODUCT_SKU_NOT_AVAILABLE");
      const [stock] = await db.select({ available: count() }).from(card).where(and(eq(card.productSkuId, record.productSkuId), eq(card.status, "UNUSED")));
      if ((stock?.available ?? 0) < record.quantity) appError("PRODUCT_STOCK_NOT_ENOUGH");
    } else if ((record.deliveryType === "MANUAL" || record.deliveryType === "EXPRESS") && !record.physicalStockReserved) {
      if (record.productSkuId === null) appError("PRODUCT_SKU_NOT_AVAILABLE");
      const [sku] = await db.select({ physicalStock: productSku.physicalStock }).from(productSku).where(eq(productSku.id, record.productSkuId)).limit(1);
      if (sku?.physicalStock !== null && (sku?.physicalStock ?? 0) < record.quantity) appError("PRODUCT_STOCK_NOT_ENOUGH");
    }

    const provider = await getEnabledPaymentProvider(this.database, record.paymentProvider as PaymentProviderKind);
    const definition = provider && getProviderDefinition(provider.provider);
    if (!provider || !definition) appError("PAYMENT_PROVIDER_NOT_AVAILABLE");

    const repository = paymentRepository(this.database);
    const attemptId = await repository.createAttempt({ orderId: record.id, provider: provider.provider, channel: record.paymentChannel });
    if (attemptId === null) appError("PAYMENT_CREATE_FAILED");
    try {
      const config = JSON.parse(provider.configJson) as Record<string, unknown>;
      const site = await getSiteSettings(this.database);
      const urls = resolvePaymentUrls(provider.provider, site.siteUrl, config);
      const payment = await definition.createAdapter(config).create({ orderNo: record.orderNo, amount: record.amount, subject: `订单 ${record.orderNo}`, channel: record.paymentChannel as PaymentChannel | undefined, currency: record.currency, notifyUrl: urls.notifyUrl, returnUrl: paymentReturnUrl(urls.returnUrl, record.orderNo) });
      await repository.completeAttempt(attemptId, payment.paymentOrderNo);
      await new PaymentLogService(this.database).writeBestEffort({ orderId: record.id, provider: provider.provider, orderNo: record.orderNo, paymentOrderNo: payment.paymentOrderNo, eventType: "RESUME", verifyStatus: "PENDING", payload: payment });
      return { orderNo: record.orderNo, amount: record.amount, paymentStatus: "UNPAID", payment };
    } catch (cause) {
      reportUnexpectedServerError("payment-resume", cause, { orderId: record.id, orderNo: record.orderNo, provider: provider.provider });
      await repository.failAttempt(attemptId).catch(() => undefined);
      await new PaymentLogService(this.database).writeBestEffort({ orderId: record.id, provider: provider.provider, orderNo: record.orderNo, eventType: "RESUME_FAILED", verifyStatus: "FAILED", message: safePaymentCreateError(cause), payload: { error: safePaymentCreateError(cause) } });
      appError("PAYMENT_CREATE_FAILED");
    }
  }

  async confirm(orderNo: string, source: string, amount?: number, paymentAttemptId?: number) {
    const repository = paymentRepository(this.database);
    const record = await repository.findOrder(orderNo);
    if (!record) appError("ORDER_NOT_FOUND");
    if (amount !== undefined && amount !== record.amount) appError("PAYMENT_AMOUNT_MISMATCH");
    const attempt = paymentAttemptId ? await repository.findAttempt(paymentAttemptId) : null;
    if (paymentAttemptId && (!attempt || attempt.orderId !== record.id)) appError("PAYMENT_CALLBACK_INVALID");
    const duplicatePayment = Boolean(paymentAttemptId && attempt?.status !== "PAID" && await repository.hasOtherPaidAttempt(record.id, paymentAttemptId));
    const result = await confirmOrderPayment(this.database, record.id);
    if (paymentAttemptId && result.outcome !== "NOT_PAYABLE") await repository.markAttemptPaid(paymentAttemptId);

    // Lock LHDN accounting revenue at transaction-date monthly average FX
    if (result.outcome === "CONFIRMED" || result.outcome === "ALREADY_PAID" || result.outcome === "DELIVERY_PENDING" || result.outcome === "DELIVERY_FAILED" || result.outcome === "PAYMENT_EXCEPTION") {
      try {
        const { recordAcctSaleFromPaidOrder } = await import("@/server/accounting/settlement");
        await recordAcctSaleFromPaidOrder(this.database, record.id);
      } catch (cause) {
        reportUnexpectedServerError("acct-sale-from-paid-order", cause, { orderId: record.id, orderNo });
      }
    }

    let outcome = result.outcome;
    let exceptionMessage: string | null = null;
    if (result.outcome === "PAYMENT_EXCEPTION") {
      exceptionMessage = result.deliveryError === "PRODUCT_OR_SKU_DISABLED"
        ? "商品、SKU 或供应商绑定已停用后仍收到付款，请人工核对支付流水并退款或处理。"
        : "订单关闭后收到付款，请人工核对支付流水并退款或处理。";
    }
    else if (duplicatePayment) {
      outcome = "PAYMENT_EXCEPTION";
      exceptionMessage = "同一订单收到多个支付尝试的付款，请人工核对并处理重复收款。";
    }
    if (exceptionMessage && paymentAttemptId) {
      await enqueueOrderEvent(this.database, { eventKey: `payment-exception:${paymentAttemptId}`, orderId: record.id, scene: "PAYMENT_EXCEPTION", errorMessage: exceptionMessage });
    }
    await new PaymentLogService(this.database).writeBestEffort({ orderId: record.id, provider: record.paymentProvider as never, orderNo, eventType: "CONFIRM", verifyStatus: outcome === "NOT_PAYABLE" ? "FAILED" : "VERIFIED", message: result.deliveryError ? `${outcome}:${result.deliveryError}` : outcome, payload: { source, paymentAttemptId, exceptionMessage } });
    return outcome;
  }

  async query(orderNo: string, ownerUserId: string | null, email?: string) {
    const queriedOrder = await (await import("@/server/order/service")).getOrderForQuery(this.database, orderNo, ownerUserId, email);
    if (!queriedOrder || queriedOrder.paymentStatus !== "UNPAID") return queriedOrder;
    const record = await paymentRepository(this.database).findOrder(orderNo);
    if (!record) return queriedOrder;
    const provider = await getEnabledPaymentProvider(this.database, record.paymentProvider as never);
    const definition = provider && getProviderDefinition(provider.provider);
    if (!provider || !definition) return queriedOrder;
    try {
      const adapter = definition.createAdapter(JSON.parse(provider.configJson) as Record<string, unknown>);
      if (!adapter.query) return queriedOrder;
      const attempt = await paymentRepository(this.database).latestAttempt(record.id);
      const result = await adapter.query({
        orderNo,
        paymentOrderNo: attempt?.paymentOrderNo ?? undefined,
        amount: record.amount,
        currency: record.currency,
      });
      const currencyMatches = !result.currency || result.currency.toUpperCase() === record.currency.toUpperCase();
      if (result.verified && result.status === "PAID" && result.amount === record.amount && currencyMatches) {
        await this.confirm(orderNo, "QUERY", result.amount, attempt?.id);
        return (await import("@/server/order/service")).getOrderForQuery(this.database, orderNo, ownerUserId, email);
      }
    } catch {
      // A query failure must leave the local pending order queryable and retryable.
    }
    return queriedOrder;
  }
}

