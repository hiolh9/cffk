import type { PaymegateConfig, PaymegateCurrency } from "@/lib/config-schemas";
import type { PaymentAdapter, PaymentNotifyResult, PaymentResult } from "./types";

const API_ORIGIN = "https://api.paymegate.com";
const CHECKOUT_HOST = "www.paymegate.com";
const CLOCK_SKEW_SECONDS = 300;

function paymentResult(values: Partial<PaymentNotifyResult> & Pick<PaymentNotifyResult, "verified" | "status" | "message">): PaymentNotifyResult {
  return { provider: "PAYMEGATE", ...values };
}

function minorAmountToDecimal(value: number) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error("PAYMEGATE_AMOUNT_INVALID");
  return `${Math.floor(value / 100)}.${String(value % 100).padStart(2, "0")}`;
}

function decimalToMinorAmount(value: unknown): number | undefined {
  if (typeof value !== "string" || !/^\d{1,14}(?:\.\d{1,2})?$/.test(value)) return undefined;
  const [whole, fraction = ""] = value.split(".");
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(minor) && minor > 0 ? minor : undefined;
}

function base64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function constantTimeEqual(left: string, right: string) {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let index = 0; index < a.length; index += 1) mismatch |= a[index]! ^ b[index]!;
  return mismatch === 0;
}

async function verifyWebhookSignature(rawBody: string, timestamp: string, received: string, secret: string) {
  if (!/^\d{10}$/.test(timestamp) || !/^[A-Za-z0-9_-]{43}$/.test(received)) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > CLOCK_SKEW_SECONDS) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${rawBody}`),
  );
  return constantTimeEqual(base64Url(new Uint8Array(digest)), received);
}

function safeCheckoutUrl(value: unknown, orderUUID: string) {
  if (typeof value !== "string" || !value) throw new Error("PAYMEGATE_CHECKOUT_URL_MISSING");
  const url = new URL(value);
  if (
    url.protocol !== "https:"
    || url.hostname !== CHECKOUT_HOST
    || url.username
    || url.password
    || url.port
    || url.pathname !== `/pay/${orderUUID}`
    || url.search
    || url.hash
  ) {
    throw new Error("PAYMEGATE_CHECKOUT_URL_INVALID");
  }
  return url.toString();
}

export function createPaymegateAdapter(config: PaymegateConfig): PaymentAdapter {
  return {
    create: async (input): Promise<PaymentResult> => {
      const currency = String(input.currency ?? "").toUpperCase() as PaymegateCurrency;
      if (!config.currencies.includes(currency)) throw new Error("PAYMEGATE_CURRENCY_NOT_SUPPORTED");
      const amount = minorAmountToDecimal(input.amount);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      let response: Response;
      try {
        response = await fetch(`${API_ORIGIN}/v1/orders`, {
          method: "POST",
          headers: {
            "X-API-Key": config.apiKey,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            ...(config.productUUID ? { productUUID: config.productUUID } : {}),
            externalId: input.orderNo,
            amount,
            currency,
            // A product-backed order inherits the concrete methods from its
            // Paymegate Product template; ["*"] is not a valid subset override.
            ...(!config.productUUID ? { paymentMethodsKeys: ["*"] } : {}),
            backUrl: input.returnUrl,
            customer: input.email ? { email: input.email } : undefined,
            metadata: { sparkpayOrderNo: input.orderNo },
          }),
          redirect: "manual",
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }

      const responseText = await response.text();
      let envelope: {
        success?: unknown;
        data?: { orderUUID?: unknown; checkoutUrl?: unknown; externalId?: unknown; amount?: unknown; currency?: unknown };
      };
      try {
        envelope = JSON.parse(responseText) as typeof envelope;
      } catch {
        throw new Error("PAYMEGATE_INVALID_RESPONSE");
      }
      const data = envelope.data;
      if (!response.ok || envelope.success !== true || !data || typeof data.orderUUID !== "string" || !data.orderUUID) {
        throw new Error(`PAYMEGATE_API_${response.status || "CREATE_FAILED"}`);
      }
      if (data.externalId !== input.orderNo || data.currency !== currency || decimalToMinorAmount(data.amount) !== input.amount) {
        throw new Error("PAYMEGATE_CREATE_ORDER_MISMATCH");
      }
      return {
        mode: "redirect",
        url: safeCheckoutUrl(data.checkoutUrl, data.orderUUID),
        paymentOrderNo: data.orderUUID,
      };
    },

    verify: async ({ rawBody = "", headers }) => {
      const eventIdHeader = headers?.get("X-Paymegate-Event-Id") ?? "";
      const eventType = headers?.get("X-Paymegate-Event") ?? "";
      const timestamp = headers?.get("X-Paymegate-Timestamp") ?? "";
      const signature = headers?.get("X-Paymegate-Signature") ?? "";
      if (!rawBody || eventType !== "order.paid" || !eventIdHeader) {
        return paymentResult({ verified: false, status: "FAILED", message: "PAYMEGATE_WEBHOOK_HEADERS_INVALID" });
      }
      if (!(await verifyWebhookSignature(rawBody, timestamp, signature, config.webhookSecret))) {
        return paymentResult({ verified: false, status: "FAILED", message: "PAYMEGATE_SIGNATURE_INVALID" });
      }

      let event: {
        id?: unknown;
        type?: unknown;
        orderUUID?: unknown;
        transactionUUID?: unknown;
        status?: unknown;
        amount?: unknown;
        currency?: unknown;
        externalId?: unknown;
      };
      try {
        event = JSON.parse(rawBody) as typeof event;
      } catch {
        return paymentResult({ verified: false, status: "FAILED", message: "PAYMEGATE_PAYLOAD_INVALID" });
      }

      const orderNo = typeof event.externalId === "string" ? event.externalId.trim() : "";
      const paymentOrderNo = typeof event.orderUUID === "string" ? event.orderUUID : "";
      const currency = typeof event.currency === "string" ? event.currency.toUpperCase() : "";
      const amount = decimalToMinorAmount(event.amount);
      const eventId = typeof event.id === "string" ? event.id : "";
      if (
        event.type !== "order.paid"
        || event.status !== "PAID"
        || !eventId
        || eventId !== eventIdHeader
        || !orderNo
        || !paymentOrderNo
        || typeof event.transactionUUID !== "string"
        || !event.transactionUUID
        || !amount
        || !config.currencies.includes(currency as PaymegateCurrency)
      ) {
        return paymentResult({ verified: false, status: "FAILED", message: "PAYMEGATE_PAYMENT_NOT_SETTLED" });
      }

      return paymentResult({
        verified: true,
        orderNo,
        paymentOrderNo,
        amount,
        currency,
        eventId,
        status: "PAID",
        message: "PAYMEGATE_WEBHOOK",
      });
    },

    query: async ({ orderNo, paymentOrderNo, amount, currency }) => {
      const expectedCurrency = String(currency ?? "").toUpperCase();
      if (
        !paymentOrderNo ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(paymentOrderNo) ||
        !expectedCurrency ||
        !config.currencies.includes(expectedCurrency as PaymegateCurrency)
      ) {
        return paymentResult({ verified: false, status: "PENDING", message: "PAYMEGATE_QUERY_INPUT_INVALID" });
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10_000);
      let response: Response;
      let responseText: string;
      try {
        response = await fetch(`${API_ORIGIN}/v1/orders/${encodeURIComponent(paymentOrderNo)}`, {
          method: "GET",
          headers: {
            "X-API-Key": config.apiKey,
            Accept: "application/json",
          },
          redirect: "manual",
          signal: controller.signal,
        });
        responseText = await response.text();
      } finally {
        clearTimeout(timeout);
      }
      let envelope: {
        success?: unknown;
        data?: {
          orderUUID?: unknown;
          externalId?: unknown;
          amount?: unknown;
          currency?: unknown;
          status?: unknown;
          forced?: unknown;
          transactionRef?: unknown;
          transactionUUID?: unknown;
          transactionId?: unknown;
          paidTransactionUUID?: unknown;
          receivingWallet?: unknown;
          providerPayoutAddress?: unknown;
          providerTxIn?: unknown;
          providerTxOut?: unknown;
          receivedAmount?: unknown;
          receivedCurrency?: unknown;
          platformFeeAmount?: unknown;
          netAmount?: unknown;
          feeCollectionStatus?: unknown;
          paidAt?: unknown;
        };
      };
      try {
        envelope = JSON.parse(responseText) as typeof envelope;
      } catch {
        throw new Error("PAYMEGATE_QUERY_INVALID_RESPONSE");
      }
      if (!response.ok || envelope.success !== true || !envelope.data) {
        throw new Error(`PAYMEGATE_QUERY_API_${response.status || "FAILED"}`);
      }

      const data = envelope.data;
      const actualCurrency = typeof data.currency === "string" ? data.currency.toUpperCase() : "";
      const actualAmount = decimalToMinorAmount(data.amount);
      // Current Paymegate Order schema exposes transactionRef for verified provider
      // settlements. Older/alternate responses may use transaction UUID aliases.
      const transactionReference = [
        data.transactionRef,
        data.transactionUUID,
        data.transactionId,
        data.paidTransactionUUID,
      ].find((value) => typeof value === "string" && value.trim().length > 0);
      const matchesOrder = data.orderUUID === paymentOrderNo && data.externalId === orderNo;
      const matchesPayment = actualAmount === amount && actualCurrency === expectedCurrency;
      const providerSettled = data.status === "PAID" && data.forced !== true && Boolean(transactionReference);

      if (!matchesOrder || !matchesPayment || !config.currencies.includes(actualCurrency as PaymegateCurrency)) {
        return paymentResult({ verified: false, status: "PENDING", message: "PAYMEGATE_QUERY_ORDER_MISMATCH" });
      }
      if (!providerSettled) {
        return paymentResult({
          verified: false,
          status: data.status === "FAILED" || data.status === "EXPIRED" || data.status === "CANCELLED" ? "FAILED" : "PENDING",
          message: data.forced === true ? "PAYMEGATE_QUERY_FORCED_PAYMENT_NOT_PROVIDER_SETTLED" : "PAYMEGATE_QUERY_NOT_PROVIDER_SETTLED",
        });
      }

      const settlement = {
        ...(typeof data.receivingWallet === "string" ? { receivingWallet: data.receivingWallet } : {}),
        ...(typeof data.providerPayoutAddress === "string" ? { providerPayoutAddress: data.providerPayoutAddress } : {}),
        ...(typeof data.providerTxIn === "string" ? { providerTxIn: data.providerTxIn } : {}),
        ...(typeof data.providerTxOut === "string" ? { providerTxOut: data.providerTxOut } : {}),
        ...(typeof data.receivedAmount === "string" ? { receivedAmount: data.receivedAmount } : {}),
        ...(typeof data.receivedCurrency === "string" ? { receivedCurrency: data.receivedCurrency.toUpperCase() } : {}),
        ...(typeof data.platformFeeAmount === "string" ? { platformFeeAmount: data.platformFeeAmount } : {}),
        ...(typeof data.netAmount === "string" ? { netAmount: data.netAmount } : {}),
        ...(typeof data.feeCollectionStatus === "string" ? { feeCollectionStatus: data.feeCollectionStatus } : {}),
        ...(typeof data.paidAt === "string" ? { paidAt: data.paidAt } : {}),
        ...(typeof data.forced === "boolean" ? { forced: data.forced } : {}),
      };

      return paymentResult({
        verified: true,
        orderNo,
        paymentOrderNo,
        amount: actualAmount,
        currency: actualCurrency,
        status: "PAID",
        message: "PAYMEGATE_API_ORDER_QUERY",
        settlement,
      });
    },
  };
}
