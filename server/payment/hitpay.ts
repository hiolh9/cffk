import type { HitpayConfig, HitpayMethod } from "@/lib/config-schemas";
import type { PaymentAdapter, PaymentNotifyResult } from "./types";

const API_BASE_URLS = {
  sandbox: "https://api.sandbox.hit-pay.com",
  production: "https://api.hit-pay.com",
} as const;

function currencyDecimals(currency: string) {
  return currency.toUpperCase() === "JPY" ? 0 : 2;
}

function toMinorAmount(value: unknown, currency: string) {
  const amount = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(amount) || amount < 0) return undefined;
  const multiplier = 10 ** currencyDecimals(currency);
  const minor = Math.round(amount * multiplier);
  return Number.isSafeInteger(minor) && Math.abs(amount * multiplier - minor) < 0.000001 ? minor : undefined;
}

function fromMinorAmount(value: number, currency: string) {
  return (value / (10 ** currencyDecimals(currency))).toFixed(currencyDecimals(currency));
}

function constantTimeEqual(left: string, right: string) {
  const a = new TextEncoder().encode(left.toLowerCase());
  const b = new TextEncoder().encode(right.toLowerCase());
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let index = 0; index < a.length; index += 1) mismatch |= a[index]! ^ b[index]!;
  return mismatch === 0;
}

async function verifySignature(rawBody: string, received: string, salt: string) {
  if (!/^[a-f0-9]{64}$/i.test(received)) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(salt),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  const expected = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return constantTimeEqual(expected, received);
}

function safeCheckoutUrl(value: unknown) {
  if (typeof value !== "string" || !value.trim()) throw new Error("HITPAY_CHECKOUT_URL_MISSING");
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname.endsWith(".hit-pay.com")) {
    throw new Error("HITPAY_CHECKOUT_URL_INVALID");
  }
  return url.toString();
}

function paymentResult(values: Partial<PaymentNotifyResult> & Pick<PaymentNotifyResult, "verified" | "status" | "message">): PaymentNotifyResult {
  return { provider: "HITPAY", ...values };
}

type HitpayWebhook = {
  id?: unknown;
  amount?: unknown;
  currency?: unknown;
  status?: unknown;
  reference_number?: unknown;
  payments?: Array<{
    id?: unknown;
    status?: unknown;
    currency?: unknown;
    amount?: unknown;
    payment_type?: unknown;
  }>;
};

export function createHitpayAdapter(config: HitpayConfig): PaymentAdapter {
  const apiBase = API_BASE_URLS[config.environment];

  return {
    create: async (input) => {
      const channel = input.channel as HitpayMethod | undefined;
      if (!channel || !config.paymentMethods.includes(channel)) throw new Error("HITPAY_METHOD_NOT_ENABLED");
      const currency = "MYR";
      const body = new URLSearchParams();
      body.set("amount", fromMinorAmount(input.amount, currency));
      body.set("currency", currency);
      body.append("payment_methods[]", channel);
      body.set("purpose", input.subject.slice(0, 255));
      if (input.email && input.email.length <= 254) body.set("email", input.email);
      body.set("reference_number", input.orderNo);
      body.set("redirect_url", input.returnUrl);
      body.set("allow_repeated_payments", "false");

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      let response: Response;
      try {
        response = await fetch(`${apiBase}/v1/payment-requests`, {
          method: "POST",
          headers: {
            "X-BUSINESS-API-KEY": config.apiKey,
            "Content-Type": "application/x-www-form-urlencoded",
            "X-Requested-With": "XMLHttpRequest",
            Accept: "application/json",
          },
          body,
          redirect: "manual",
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }
      const responseText = await response.text();
      let payload: { id?: unknown; url?: unknown; amount?: unknown; currency?: unknown; status?: unknown };
      try {
        payload = JSON.parse(responseText) as typeof payload;
      } catch {
        throw new Error("HITPAY_INVALID_RESPONSE");
      }
      if (!response.ok) {
        throw new Error(`HITPAY_API_${response.status}`);
      }
      if (typeof payload.id !== "string" || !payload.id || payload.status !== "pending") {
        throw new Error("HITPAY_CREATE_FAILED");
      }
      const responseAmount = toMinorAmount(payload.amount, currency);
      if (responseAmount !== undefined && responseAmount !== input.amount) {
        throw new Error("HITPAY_CREATE_AMOUNT_MISMATCH");
      }
      if (typeof payload.currency === "string" && payload.currency.toUpperCase() !== currency) {
        throw new Error("HITPAY_CREATE_CURRENCY_MISMATCH");
      }
      return {
        mode: "redirect",
        url: safeCheckoutUrl(payload.url),
        paymentOrderNo: payload.id,
      };
    },

    verify: async ({ rawBody = "", headers }) => {
      const signature = headers?.get("Hitpay-Signature") ?? "";
      if (!rawBody || !(await verifySignature(rawBody, signature, config.webhookSalt))) {
        return paymentResult({ verified: false, status: "FAILED", message: "HITPAY_SIGNATURE_INVALID" });
      }
      if (headers?.get("Hitpay-Event-Type") !== "completed" || headers?.get("Hitpay-Event-Object") !== "payment_request") {
        return paymentResult({ verified: false, status: "FAILED", message: "HITPAY_EVENT_INVALID" });
      }

      let event: HitpayWebhook;
      try {
        event = JSON.parse(rawBody) as HitpayWebhook;
      } catch {
        return paymentResult({ verified: false, status: "FAILED", message: "HITPAY_PAYLOAD_INVALID" });
      }

      const orderNo = typeof event.reference_number === "string" ? event.reference_number.trim() : "";
      const paymentOrderNo = typeof event.id === "string" ? event.id : "";
      const currency = typeof event.currency === "string" ? event.currency.toUpperCase() : "";
      const amount = toMinorAmount(event.amount, currency);
      const successfulPayments = Array.isArray(event.payments)
        ? event.payments.filter((payment) => payment?.status === "succeeded")
        : [];
      const paymentMatches = successfulPayments.some((payment) =>
        typeof payment.currency === "string"
        && payment.currency.toUpperCase() === currency
        && toMinorAmount(payment.amount, currency) === amount,
      );
      if (!orderNo || !paymentOrderNo || !amount || !currency || !paymentMatches || event.status !== "completed") {
        return paymentResult({ verified: false, status: "FAILED", message: "HITPAY_PAYMENT_NOT_COMPLETED" });
      }

      return paymentResult({
        verified: true,
        orderNo,
        paymentOrderNo,
        amount,
        currency,
        status: "PAID",
        message: "HITPAY_WEBHOOK",
      });
    },
  };
}
