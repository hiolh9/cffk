import assert from "node:assert/strict";
import { createHash, createHmac, generateKeyPairSync, sign as signData } from "node:crypto";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { AppError } from "../../lib/app-error";
import { canonicalizeAlipayParameters } from "../../lib/payment-utils";
import { mergePaymentProviderConfig, mergePaymentUrls, rebasePaymentUrl } from "../../server/payment/admin.telefunc";
import { createProviderAdapter } from "../../server/payment/providers";
import { normalizePaymentCallbackPayload } from "../../server/payment/callback-payload";
import { paymentCallbackResponse } from "../../server/payment/callback-service";
import { getPaymentUrlDefaults, resolvePaymentUrls } from "../../server/payment/registry";

const testKeyPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const testPrivateKey = testKeyPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const testPublicKey = testKeyPair.publicKey.export({ type: "spki", format: "pem" }).toString();

function rawPemBody(pem: string) {
  return pem.replace(/-----BEGIN [^-]+-----/g, "").replace(/-----END [^-]+-----/g, "").replace(/\s+/g, "");
}

async function encryptHashpayCallback(value: unknown) {
  const publicKey = await crypto.subtle.importKey(
    "spki",
    Buffer.from(rawPemBody(testPublicKey), "base64"),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["encrypt"],
  );
  const aesKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
  const aesRaw = await crypto.subtle.exportKey("raw", aesKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aesKey, new TextEncoder().encode(JSON.stringify(value)));
  const key = await crypto.subtle.encrypt({ name: "RSA-OAEP" }, publicKey, aesRaw);
  return JSON.stringify({ key: Buffer.from(key).toString("base64"), iv: Buffer.from(iv).toString("base64"), data: Buffer.from(data).toString("base64") });
}

const epayConfig = {
  schemaVersion: 1,
  baseUrl: "https://epay.example",
  pid: "1000",
  key: "old-secret",
  epayChannels: ["alipay", "wxpay"],
  notifyUrl: "https://shop.example/payments/epay",
  returnUrl: "https://shop.example/payment-result",
};

function appErrorCode(operation: () => unknown) {
  try {
    operation();
    return null;
  } catch (cause) {
    return cause instanceof AppError ? cause.code : null;
  }
}

test("payment URL defaults use the configured site origin and fixed provider paths", () => {
  assert.deepEqual(getPaymentUrlDefaults("EPAY", "https://shop.example.com/store/"), {
    notifyUrl: "https://shop.example.com/api/payments/epay/notify",
    returnUrl: "https://shop.example.com/payment-result",
  });
  assert.deepEqual(getPaymentUrlDefaults("HASHPAY", null), { notifyUrl: "", returnUrl: "" });
  assert.deepEqual(getPaymentUrlDefaults("PAYMEGATE", "https://sparkpay.my"), {
    notifyUrl: "https://sparkpay.my/api/payments/paymegate/notify",
    returnUrl: "https://sparkpay.my/payment-result",
  });
});

test("Stripe callback payloads retain nested JSON and the exact raw body", () => {
  const rawBody = '{"id":"evt_1","data":{"object":{"metadata":{"orderNo":"ORD-1"},"amount_total":1234}}}';
  assert.deepEqual(
    normalizePaymentCallbackPayload("POST", "https://shop.example/api/payments/stripe/notify", rawBody, "STRIPE"),
    { id: "evt_1", __raw_body: rawBody },
  );
});

test("payment callback payloads retain GET query data and raw JSON bodies", () => {
  assert.deepEqual(
    normalizePaymentCallbackPayload("GET", "https://shop.example/api/payments/epay/notify?out_trade_no=ORD-1&sign=signature", ""),
    { out_trade_no: "ORD-1", sign: "signature" },
  );
  assert.deepEqual(
    normalizePaymentCallbackPayload("POST", "https://shop.example/api/payments/stripe/notify", '{"id":"evt_1"}', "STRIPE"),
    { id: "evt_1", __raw_body: '{"id":"evt_1"}' },
  );
});

test("payment callback payloads reject ambiguous and oversized input", () => {
  assert.throws(
    () => normalizePaymentCallbackPayload("POST", "https://shop.example/api/payments/epay/notify", "order=ORD-1&order=ORD-2"),
    /PAYMENT_CALLBACK_PAYLOAD_INVALID/,
  );
  assert.throws(
    () => normalizePaymentCallbackPayload("POST", "https://shop.example/api/payments/stripe/notify", '{"data":{"nested":"value"}}'),
    /PAYMENT_CALLBACK_PAYLOAD_INVALID/,
  );
  assert.throws(
    () => normalizePaymentCallbackPayload("POST", "https://shop.example/api/payments/stripe/notify", "x".repeat(64 * 1024 + 1)),
    /PAYMENT_CALLBACK_PAYLOAD_INVALID/,
  );
});

test("rebases stored payment URLs after the site domain changes", () => {
  assert.equal(
    rebasePaymentUrl("https://old.example/payment-result?orderNo=1#done", "https://new.example/payment-result", "https://new.example"),
    "https://new.example/payment-result?orderNo=1#done",
  );
  assert.equal(rebasePaymentUrl("", "https://new.example/payment-result", "https://new.example"), "https://new.example/payment-result");
});

test("payment URLs use the current site origin for legacy and path values", () => {
  assert.deepEqual(resolvePaymentUrls("EPAY", "https://new.example.com", { notifyUrl: "https://old.example.com/api/payments/epay/notify", returnUrl: "https://old.example.com/payment-result" }), {
    notifyUrl: "https://new.example.com/api/payments/epay/notify",
    returnUrl: "https://new.example.com/payment-result",
  });
  assert.deepEqual(resolvePaymentUrls("EPAY", "https://new.example.com", { returnUrl: "/payment-result" }), {
    notifyUrl: "https://new.example.com/api/payments/epay/notify",
    returnUrl: "https://new.example.com/payment-result",
  });
});

test("payment URL validation identifies the invalid field", () => {
  assert.equal(appErrorCode(() => mergePaymentUrls("EPAY", "https://shop.example", {
    notifyUrl: "https://shop.example/api/payments/alipay/notify",
    returnUrl: "https://shop.example/payment-result",
  })), "PAYMENT_NOTIFY_URL_INVALID");
  assert.equal(appErrorCode(() => mergePaymentUrls("EPAY", "https://shop.example", {
    notifyUrl: "https://shop.example/api/payments/epay/notify/unused",
    returnUrl: "https://shop.example/payment-result",
  })), "PAYMENT_NOTIFY_URL_INVALID");
  assert.equal(appErrorCode(() => mergePaymentUrls("EPAY", "https://shop.example", {
    notifyUrl: "https://shop.example/api/payments/epay/notify?test=1",
    returnUrl: "https://shop.example/payment-result",
  })), "PAYMENT_NOTIFY_URL_INVALID");
  assert.equal(appErrorCode(() => mergePaymentUrls("EPAY", "https://shop.example", {
    notifyUrl: "https://shop.example/api/payments/epay/notify",
    returnUrl: "https://other.example/payment-result",
  })), "PAYMENT_RETURN_URL_INVALID");
});

test("payment provider config preserves, replaces, and clears sensitive values", () => {
  const preserved = JSON.parse(mergePaymentProviderConfig({
    provider: "EPAY",
    currentConfigJson: JSON.stringify(epayConfig),
    values: { pid: "2000", baseUrl: epayConfig.baseUrl, epayChannels: ["wxpay"], notifyUrl: epayConfig.notifyUrl, returnUrl: epayConfig.returnUrl },
  }));
  assert.equal(preserved.key, "old-secret");
  assert.equal(preserved.pid, "2000");

  const replaced = JSON.parse(mergePaymentProviderConfig({
    provider: "EPAY",
    currentConfigJson: JSON.stringify(epayConfig),
    values: { pid: epayConfig.pid, baseUrl: epayConfig.baseUrl, key: "new-secret", epayChannels: epayConfig.epayChannels, notifyUrl: epayConfig.notifyUrl, returnUrl: epayConfig.returnUrl },
  }));
  assert.equal(replaced.key, "new-secret");

  const repaired = JSON.parse(mergePaymentProviderConfig({
    provider: "EPAY",
    currentConfigJson: JSON.stringify({ ...epayConfig, unknown: "stale" }),
    values: { pid: epayConfig.pid, baseUrl: epayConfig.baseUrl, key: "replacement-secret", epayChannels: epayConfig.epayChannels, notifyUrl: epayConfig.notifyUrl, returnUrl: epayConfig.returnUrl },
  }));
  assert.equal(repaired.key, "replacement-secret");
  assert.equal("unknown" in repaired, false);

  assert.equal(appErrorCode(() => mergePaymentProviderConfig({
    provider: "EPAY",
    currentConfigJson: JSON.stringify(epayConfig),
    values: { pid: epayConfig.pid, baseUrl: epayConfig.baseUrl, key: null, epayChannels: epayConfig.epayChannels, notifyUrl: epayConfig.notifyUrl, returnUrl: epayConfig.returnUrl },
  })), "PAYMENT_CONFIG_INVALID");
});

test("payment provider config rejects unknown fields", () => {
  assert.equal(appErrorCode(() => mergePaymentProviderConfig({
    provider: "EPAY",
    currentConfigJson: JSON.stringify(epayConfig),
    values: { ...epayConfig, unknown: "unexpected" },
  })), "PAYMENT_CONFIG_INVALID");

});

test("Epay adapter creates a signed redirect URL", async () => {
  const adapter = createProviderAdapter("EPAY", epayConfig);
  const payment = await adapter.create({ orderNo: "ORD-1", amount: 1234, subject: "Order", channel: "wxpay", notifyUrl: epayConfig.notifyUrl, returnUrl: epayConfig.returnUrl });
  assert.equal(payment.mode, "redirect");
  const url = new URL(payment.url!);
  assert.equal(url.pathname, "/submit.php");
  assert.equal(url.searchParams.get("pid"), "1000");
  assert.equal(url.searchParams.get("type"), "wxpay");
  assert.equal(url.searchParams.get("money"), "12.34");
  assert.equal(url.searchParams.get("sign_type"), "MD5");
  assert.ok(url.searchParams.get("sign"));
});

test("BEpusdt and Stripe adapters create provider requests and surface failures", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Request[] = [];
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    if (request.url.includes("bepusdt")) return new Response(`\uFEFF${JSON.stringify({ status_code: 200, data: { payment_url: "https://cashier.example/pay", trade_id: "TRADE-1" } })}`, { status: 200 });
    return new Response(JSON.stringify({ id: "cs_1", url: "https://checkout.stripe.example/session" }), { status: 200 });
  };
  try {
    const bepusdt = createProviderAdapter("BEPUSDT", { schemaVersion: 1, baseUrl: "https://bepusdt.example", appSecret: "secret", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    const bepPayment = await bepusdt.create({ orderNo: "ORD-2", amount: 200, subject: "Order", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    assert.deepEqual(bepPayment, { mode: "redirect", url: "https://cashier.example/pay", paymentOrderNo: "TRADE-1" });

    const stripe = createProviderAdapter("STRIPE", { schemaVersion: 1, secretKey: "sk_test", webhookSecret: "whsec_test", currency: "usd", notifyUrl: "https://shop.example/api/payments/stripe/notify", returnUrl: "https://shop.example/result" });
    const stripePayment = await stripe.create({ orderNo: "ORD-3", amount: 1234, subject: "Order", notifyUrl: "https://shop.example/api/payments/stripe/notify", returnUrl: "https://shop.example/result" });
    assert.equal(stripePayment.paymentOrderNo, "cs_1");
    assert.equal(requests.length, 2);
    assert.equal(JSON.parse(await requests[0]!.text()).signature.length, 32);
    assert.equal(requests[0]!.redirect, "manual", "BEpusdt signed requests must never follow redirects");
    assert.equal(requests[1]!.redirect, "manual", "Stripe bearer credentials must never follow redirects");
    const stripePayload = new URLSearchParams(await requests[1]!.text());
    assert.equal(stripePayload.get("line_items[0][price_data][unit_amount]"), "1234");
    assert.equal(stripePayload.get("metadata[orderNo]"), "ORD-3");
    assert.equal(stripePayload.get("payment_intent_data[metadata][orderNo]"), "ORD-3");
  } finally {
    globalThis.fetch = originalFetch;
  }
});



test("authenticated BEpusdt, Stripe and HashPay API requests reject redirects", async () => {
  const originalFetch = globalThis.fetch;
  const redirectModes: Array<RequestRedirect | undefined> = [];
  globalThis.fetch = async (_input, init) => {
    redirectModes.push(init?.redirect);
    return new Response(null, { status: 302, headers: { location: "https://redirect-target.example/steal-credentials" } });
  };
  try {
    const bepusdt = createProviderAdapter("BEPUSDT", { schemaVersion: 1, baseUrl: "https://bepusdt.example", appSecret: "secret", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    await assert.rejects(() => bepusdt.create({ orderNo: "ORD-REDIRECT-BEP", amount: 100, subject: "Order", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" }), /BEPUSDT_REDIRECT_REJECTED/);

    const stripe = createProviderAdapter("STRIPE", { schemaVersion: 1, secretKey: "sk_test", webhookSecret: "whsec_test", currency: "usd", notifyUrl: "https://shop.example/api/payments/stripe/notify", returnUrl: "https://shop.example/result" });
    await assert.rejects(() => stripe.create({ orderNo: "ORD-REDIRECT-STRIPE", amount: 100, subject: "Order", notifyUrl: "https://shop.example/api/payments/stripe/notify", returnUrl: "https://shop.example/result" }), /STRIPE_REDIRECT_REJECTED/);
    await assert.rejects(() => stripe.query!({ orderNo: "ORD-REDIRECT-STRIPE", paymentOrderNo: "cs_redirect", amount: 100 }), /STRIPE_REDIRECT_REJECTED/);

    const hashpay = createProviderAdapter("HASHPAY", { schemaVersion: 1, baseUrl: "https://hashpay.example", merchantId: "merchant-1", privateKey: testPrivateKey, currency: "USD", notifyUrl: "https://shop.example/api/payments/hashpay/notify", returnUrl: "https://shop.example/result" });
    await assert.rejects(() => hashpay.create({ orderNo: "ORD-REDIRECT-HASHPAY", amount: 100, subject: "Order", notifyUrl: "https://shop.example/api/payments/hashpay/notify", returnUrl: "https://shop.example/result" }), /HASHPAY_REDIRECT_REJECTED/);

    assert.deepEqual(redirectModes, ["manual", "manual", "manual", "manual"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Alipay accepts raw Base64 keys and preserves a complete sandbox gateway URL", async () => {
  const adapter = createProviderAdapter("ALIPAY", {
    schemaVersion: 1,
    modes: ["web"],
    baseUrl: "https://openapi-sandbox.dl.alipaydev.com/gateway.do",
    appId: "app-1",
    sellerId: "seller-1",
    privateKey: rawPemBody(testPrivateKey),
    alipayPublicKey: rawPemBody(testPublicKey),
    notifyUrl: "https://shop.example/notify",
    returnUrl: "https://shop.example/result",
  });

  const payment = await adapter.create({ orderNo: "ORD-raw-key", amount: 1234, subject: "Order", channel: "web", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
  const url = new URL(payment.url!);
  assert.equal(url.pathname, "/gateway.do");
  assert.equal(url.searchParams.get("method"), "alipay.trade.page.pay");
  assert.ok(url.searchParams.get("sign"));
});

test("Alipay treats a missing provider trade as verified pending", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    alipay_trade_query_response: {
      code: "40004",
      sub_code: "ACQ.TRADE_NOT_EXIST",
      sub_msg: "交易不存在",
    },
  }), { status: 200 });
  try {
    const adapter = createProviderAdapter("ALIPAY", {
      schemaVersion: 1,
      modes: ["web"],
      baseUrl: "https://openapi.alipay.example",
      appId: "app-1",
      sellerId: "seller-1",
      privateKey: testPrivateKey,
      alipayPublicKey: "unused-for-query",
      notifyUrl: "https://shop.example/notify",
      returnUrl: "https://shop.example/result",
    });
    const result = await adapter.query!({ orderNo: "ORD-missing", amount: 1234 });
    assert.deepEqual(result, {
      provider: "ALIPAY",
      verified: true,
      orderNo: "ORD-missing",
      paymentOrderNo: "ORD-missing",
      amount: undefined,
      status: "PENDING",
      message: "ALIPAY_TRADE_NOT_EXIST",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Alipay keeps other query errors unverified", async () => {
  const originalFetch = globalThis.fetch;
  let redirectMode: RequestRedirect | undefined;
  globalThis.fetch = async (_input, init) => {
    redirectMode = init?.redirect;
    return new Response(JSON.stringify({
    alipay_trade_query_response: {
      code: "40002",
      sub_code: "isv.invalid-signature",
    },
  }), { status: 200 });
  };
  try {
    const adapter = createProviderAdapter("ALIPAY", {
      schemaVersion: 1,
      modes: ["web"],
      baseUrl: "https://openapi.alipay.example",
      appId: "app-1",
      sellerId: "seller-1",
      privateKey: testPrivateKey,
      alipayPublicKey: "unused-for-query",
      notifyUrl: "https://shop.example/notify",
      returnUrl: "https://shop.example/result",
    });
    const result = await adapter.query!({ orderNo: "ORD-failed", amount: 1234 });
    assert.equal(result.verified, false);
    assert.equal(result.status, "PENDING");
    assert.equal(result.message, "ALIPAY_QUERY_FAILED");
    assert.equal(redirectMode, "manual", "Alipay signed queries must never follow redirects");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Alipay web and face-to-face modes create signed provider requests", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Request[] = [];
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    return new Response(JSON.stringify({ alipay_trade_precreate_response: { code: "10000", out_trade_no: "ORD-5", qr_code: "https://qr.example/code" } }), { status: 200 });
  };
  try {
    const adapter = createProviderAdapter("ALIPAY", { schemaVersion: 1, modes: ["web", "face_to_face"], baseUrl: "https://openapi.alipay.example", appId: "app-1", sellerId: "seller-1", privateKey: testPrivateKey, alipayPublicKey: "unused-for-create", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    const web = await adapter.create({ orderNo: "ORD-5", amount: 1234, subject: "Order", channel: "web", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    assert.equal(web.mode, "redirect");
    const webUrl = new URL(web.url!);
    assert.equal(webUrl.searchParams.get("method"), "alipay.trade.page.pay");
    assert.ok(webUrl.searchParams.get("sign"));

    const wap = await adapter.create({ orderNo: "ORD-5", amount: 1234, subject: "Order", channel: "wap", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    const wapPayload = new URL(wap.url!).searchParams;
    assert.equal(wapPayload.get("method"), "alipay.trade.wap.pay");
    assert.equal(JSON.parse(wapPayload.get("biz_content")!).product_code, "QUICK_WAP_WAY");

    const faceToFace = await adapter.create({ orderNo: "ORD-5", amount: 1234, subject: "Order", channel: "face_to_face", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    assert.deepEqual(faceToFace, { mode: "qr", qrCode: "https://qr.example/code", paymentOrderNo: "ORD-5" });
    assert.equal(requests.length, 1);
    assert.equal(requests[0]!.redirect, "manual", "Alipay signed requests must never follow redirects");
    const faceUrl = new URL(requests[0]!.url);
    assert.equal(faceUrl.searchParams.get("method"), "alipay.trade.precreate");
    assert.equal(JSON.parse(faceUrl.searchParams.get("biz_content")!).product_code, "QR_CODE_OFFLINE");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Alipay callbacks require the configured application and seller IDs", async () => {
  const adapter = createProviderAdapter("ALIPAY", { schemaVersion: 1, modes: ["web"], baseUrl: "https://openapi.alipay.example", appId: "expected-app", sellerId: "seller-1", privateKey: testPrivateKey, alipayPublicKey: testPublicKey, notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
  for (const identity of [{ app_id: "other-app", seller_id: "seller-1" }, { app_id: "expected-app", seller_id: "other-seller" }]) {
    const payload = { ...identity, out_trade_no: "ORD-5", trade_no: "TRADE-5", total_amount: "12.34", trade_status: "TRADE_SUCCESS", sign_type: "RSA2" };
    const sign = signData("RSA-SHA256", Buffer.from(canonicalizeAlipayParameters(payload, true)), testPrivateKey).toString("base64");
    const result = await adapter.verify({ payload: { ...payload, sign } });
    assert.equal(result.verified, false);
  }
});

test("Alipay active query rejects a response for another merchant order", async () => {
  const originalFetch = globalThis.fetch;
  let redirectMode: RequestRedirect | undefined;
  globalThis.fetch = async (_input, init) => {
    redirectMode = init?.redirect;
    return new Response(JSON.stringify({ alipay_trade_query_response: { code: "10000", out_trade_no: "ORD-other", trade_no: "TRADE-5", total_amount: "12.34", trade_status: "TRADE_SUCCESS" } }), { status: 200 });
  };
  try {
    const adapter = createProviderAdapter("ALIPAY", { schemaVersion: 1, modes: ["web"], baseUrl: "https://openapi.alipay.example", appId: "app-1", sellerId: "seller-1", privateKey: testPrivateKey, alipayPublicKey: testPublicKey, notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    const result = await adapter.query!({ orderNo: "ORD-5", amount: 1234 });
    assert.deepEqual(result, { provider: "ALIPAY", verified: false, orderNo: "ORD-5", paymentOrderNo: "TRADE-5", amount: 1234, status: "PENDING", message: "ALIPAY_QUERY_FAILED" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HashPay adapter creates a signed provider request", async () => {
  const originalFetch = globalThis.fetch;
  let request: Request | undefined;
  globalThis.fetch = async (input, init) => {
    request = new Request(input, init);
    return new Response(JSON.stringify({ checkoutUrl: "https://hashpay.example/checkout", order: { id: "HP-1" } }), { status: 200 });
  };
  try {
    const adapter = createProviderAdapter("HASHPAY", { schemaVersion: 1, baseUrl: "https://hashpay.example", merchantId: "merchant-1", privateKey: testPrivateKey, currency: "USD", notifyUrl: "https://shop.example/api/payments/hashpay/notify", returnUrl: "https://shop.example/result" });
    const payment = await adapter.create({ orderNo: "ORD-6", amount: 999, subject: "Order", notifyUrl: "https://shop.example/api/payments/hashpay/notify", returnUrl: "https://shop.example/result" });
    assert.deepEqual(payment, { mode: "redirect", url: "https://hashpay.example/checkout", paymentOrderNo: "HP-1" });
    assert.equal(request!.headers.get("X-Merchant-Id"), "merchant-1");
    assert.ok(request!.headers.get("X-Signature"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HashPay callbacks reject invalid decrypted business fields", async () => {
  const adapter = createProviderAdapter("HASHPAY", { schemaVersion: 1, baseUrl: "https://hashpay.example", merchantId: "merchant-1", privateKey: testPrivateKey, currency: "USD", notifyUrl: "https://shop.example/api/payments/hashpay/notify", returnUrl: "https://shop.example/result" });
  const timestamp = Math.floor(Date.now() / 1000);
  for (const payload of [
    { merchantNo: "", amount: 1, status: "paid" },
    { merchantNo: "ORD-HP-1", amount: 0, status: "paid" },
    { merchantNo: "ORD-HP-1", amount: "invalid", status: "paid" },
  ]) {
    const result = await adapter.verify({ payload: {}, rawBody: await encryptHashpayCallback({ timestamp, payload }) });
    assert.equal(result.verified, false);
    assert.equal(result.message, "HASHPAY_CALLBACK_INVALID");
  }
  const invalidTimestamp = await adapter.verify({ payload: {}, rawBody: await encryptHashpayCallback({ timestamp: "not-an-integer", payload: { merchantNo: "ORD-HP-1", amount: 1 } }) });
  assert.equal(invalidTimestamp.verified, false);
});

test("Epay and BEpusdt callbacks enforce signed provider status", async () => {
  const epay = createProviderAdapter("EPAY", epayConfig);
  const epayResult = await epay.verify({ payload: { pid: "1000", out_trade_no: "ORD-7", money: "1.00", trade_status: "TRADE_CLOSED", status: "success", sign: "invalid", sign_type: "MD5" } });
  assert.equal(epayResult.verified, false);
  assert.equal(epayResult.status, "FAILED");

  const bepusdt = createProviderAdapter("BEPUSDT", { schemaVersion: 1, baseUrl: "https://bepusdt.example", appSecret: "secret", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
  const payload = { order_id: "ORD-7", trade_id: "TRADE-7", amount: "1.00", status: "2", optional: "" };
  const canonical = Object.entries(payload).filter(([, value]) => value !== "").sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => `${key}=${value}`).join("&");
  const signature = createHash("md5").update(`${canonical}secret`).digest("hex");
  const rawBody = JSON.stringify({ ...payload, signature });
  const normalized = normalizePaymentCallbackPayload("POST", "https://shop.example/api/payments/bepusdt/notify", rawBody, "BEPUSDT");
  const bepusdtResult = await bepusdt.verify({ payload: normalized, rawBody });
  assert.equal(bepusdtResult.verified, true);
  assert.equal(bepusdtResult.status, "PAID");
});

test("BEpusdt create rejects incomplete or non-success gateway responses", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ status_code: 200, data: {} }), { status: 200 });
  try {
    const adapter = createProviderAdapter("BEPUSDT", { schemaVersion: 1, baseUrl: "https://bepusdt.example", appSecret: "secret", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    await assert.rejects(() => adapter.create({ orderNo: "ORD-8", amount: 100, subject: "Order", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" }), /BEPUSDT_CREATE_FAILED/);
    globalThis.fetch = async () => new Response(JSON.stringify({ status_code: 400, data: { payment_url: "https://cashier.example/pay" } }), { status: 200 });
    await assert.rejects(() => adapter.create({ orderNo: "ORD-9", amount: 100, subject: "Order", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" }), /BEPUSDT_CREATE_FAILED/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("provider creates reject successful responses without third-party order IDs", async () => {
  const originalFetch = globalThis.fetch;
  try {
    const bepusdt = createProviderAdapter("BEPUSDT", { schemaVersion: 1, baseUrl: "https://bepusdt.example", appSecret: "secret", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" });
    globalThis.fetch = async () => new Response(JSON.stringify({ status_code: 200, data: { payment_url: "https://cashier.example/pay" } }), { status: 200 });
    await assert.rejects(() => bepusdt.create({ orderNo: "ORD-ID-1", amount: 100, subject: "Order", notifyUrl: "https://shop.example/notify", returnUrl: "https://shop.example/result" }), /BEPUSDT_CREATE_FAILED/);

    const stripe = createProviderAdapter("STRIPE", { schemaVersion: 1, secretKey: "sk_test", webhookSecret: "whsec_test", currency: "usd", notifyUrl: "https://shop.example/api/payments/stripe/notify", returnUrl: "https://shop.example/result" });
    globalThis.fetch = async () => new Response(JSON.stringify({ url: "https://checkout.stripe.example/session" }), { status: 200 });
    await assert.rejects(() => stripe.create({ orderNo: "ORD-ID-2", amount: 100, subject: "Order", notifyUrl: "https://shop.example/api/payments/stripe/notify", returnUrl: "https://shop.example/result" }), /STRIPE_CREATE_FAILED/);

    const hashpay = createProviderAdapter("HASHPAY", { schemaVersion: 1, baseUrl: "https://hashpay.example", merchantId: "merchant-1", privateKey: testPrivateKey, currency: "USD", notifyUrl: "https://shop.example/api/payments/hashpay/notify", returnUrl: "https://shop.example/result" });
    globalThis.fetch = async () => new Response(JSON.stringify({ checkoutUrl: "https://hashpay.example/checkout", order: {} }), { status: 200 });
    await assert.rejects(() => hashpay.create({ orderNo: "ORD-ID-3", amount: 100, subject: "Order", notifyUrl: "https://shop.example/api/payments/hashpay/notify", returnUrl: "https://shop.example/result" }), /HASHPAY_CREATE_FAILED/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Stripe completed callbacks require a paid Checkout Session", async () => {
  const adapter = createProviderAdapter("STRIPE", { schemaVersion: 1, secretKey: "sk_test", webhookSecret: "whsec_test", currency: "usd", notifyUrl: "https://shop.example/api/payments/stripe/notify", returnUrl: "https://shop.example/result" });
  const rawBody = JSON.stringify({ type: "checkout.session.completed", data: { object: { id: "cs_1", metadata: { orderNo: "ORD-3" }, amount_total: 1234, currency: "usd", payment_status: "unpaid" } } });
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = createHmac("sha256", "whsec_test").update(`${timestamp}.${rawBody}`).digest("hex");
  const result = await adapter.verify({ payload: {}, rawBody, headers: new Headers({ "Stripe-Signature": `t=${timestamp},v1=${signature}` }) });
  assert.equal(result.verified, true);
  assert.equal(result.status, "PENDING");
});

test("payment callbacks use provider-compatible text responses", () => {
  assert.deepEqual(paymentCallbackResponse(true), { body: "success", contentType: "text/plain", status: 200 });
  assert.deepEqual(paymentCallbackResponse(false), { body: "fail", contentType: "text/plain", status: 400 });
});

test("Stripe active query verifies order ownership before confirming payment", async () => {
  const originalFetch = globalThis.fetch;
  let redirectMode: RequestRedirect | undefined;
  globalThis.fetch = async (_input, init) => {
    redirectMode = init?.redirect;
    return new Response(JSON.stringify({ id: "cs_1", metadata: { orderNo: "ORD-4" }, amount_total: 100, currency: "usd", payment_status: "paid" }), { status: 200 });
  };
  try {
    const adapter = createProviderAdapter("STRIPE", { schemaVersion: 1, secretKey: "sk_test", webhookSecret: "whsec_test", currency: "usd", notifyUrl: "https://shop.example/api/payments/stripe/notify", returnUrl: "https://shop.example/result" });
    const result = await adapter.query!({ orderNo: "ORD-4", paymentOrderNo: "cs_1", amount: 100 });
    assert.deepEqual(result, { provider: "STRIPE", verified: true, orderNo: "ORD-4", paymentOrderNo: "cs_1", amount: 100, currency: "usd", status: "PAID", message: "STRIPE_QUERY" });
    assert.equal(redirectMode, "manual", "Stripe bearer credentials must never follow redirects");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Stripe active query rejects a session owned by another order", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ id: "cs_1", metadata: { orderNo: "ORD-other" }, amount_total: 100, currency: "usd", payment_status: "paid" }), { status: 200 });
  try {
    const adapter = createProviderAdapter("STRIPE", { schemaVersion: 1, secretKey: "sk_test", webhookSecret: "whsec_test", currency: "usd", notifyUrl: "https://shop.example/api/payments/stripe/notify", returnUrl: "https://shop.example/result" });
    const result = await adapter.query!({ orderNo: "ORD-4", paymentOrderNo: "cs_1", amount: 100 });
    assert.deepEqual(result, { provider: "STRIPE", verified: false, orderNo: "ORD-4", paymentOrderNo: "cs_1", status: "PENDING", message: "STRIPE_QUERY_FAILED" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("PerPay adapter signs create requests and validates checkout response", async () => {
  const originalFetch = globalThis.fetch;
  let request: Request | undefined;
  let createRequest: Request | undefined;
  const token = "pct1_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  globalThis.fetch = async (input, init) => {
    request = new Request(input, init);
    if (request.url.endsWith("/api/v1/orders")) { createRequest = request; return new Response(JSON.stringify({ data: { order_id: "550e8400-e29b-41d4-a716-446655440000", merchant_order_no: "ORD-PP-1", currency: "CNY", checkout: { token, checkout_url: `https://perpay.example/checkout/${token}` } } }), { status: 200, headers: { "content-type": "application/json" } }); }
    return new Response(JSON.stringify({ data: { merchant_order_no: "ORD-PP-1", requested_amount_cents: 1234, currency: "CNY", payment_instructions: { payable_amount_cents: 1235, currency: "CNY", collection_code_payload: "https://qr.alipay.com/fixed-code" }, checkout: { status: "OPEN" }, payment: { status: "UNPAID" } } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: secret, webhookSecret: secret, notifyUrl: "https://shop.example/api/payments/perpay/notify", returnUrl: "https://shop.example/payment-result" });
    const payment = await adapter.create({ orderNo: "ORD-PP-1", amount: 1234, subject: "Order", notifyUrl: "https://shop.example/api/payments/perpay/notify", returnUrl: "https://shop.example/payment-result" });
    assert.equal(payment.mode, "qr");
    assert.equal(payment.paymentOrderNo, "550e8400-e29b-41d4-a716-446655440000");
    assert.equal(payment.payableAmount, 1235);
    assert.equal(createRequest!.method, "POST");
    assert.equal(createRequest!.headers.get("X-PerPay-Client-Id"), "default");
    assert.match(createRequest!.headers.get("X-PerPay-Signature") ?? "", /^[0-9a-f]{64}$/);
    assert.equal(JSON.parse(await createRequest!.text()).amount_cents, 1234);
    assert.equal(request!.method, "GET");
  } finally { globalThis.fetch = originalFetch; }
});

test("PerPay adapter returns the order-bound collection QR and payable amount", async () => {
  const originalFetch = globalThis.fetch;
  const secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const token = "pct1_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const requests: Request[] = [];
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    if (request.url.endsWith("/api/v1/orders")) {
      return new Response(JSON.stringify({ data: { order_id: "550e8400-e29b-41d4-a716-446655440010", merchant_order_no: "ORD-PP-QR", currency: "CNY", checkout: { token, checkout_url: `https://perpay.example/checkout/${token}` } } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ data: { merchant_order_no: "ORD-PP-QR", requested_amount_cents: 1234, currency: "CNY", payment_instructions: { payable_amount_cents: 1235, currency: "CNY", collection_code_payload: "https://qr.alipay.com/fixed-code" }, checkout: { status: "OPEN" }, payment: { status: "UNPAID" } } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: secret, webhookSecret: secret, notifyUrl: "https://shop.example/api/payments/perpay/notify", returnUrl: "https://shop.example/payment-result" });
    const payment = await adapter.create({ orderNo: "ORD-PP-QR", amount: 1234, subject: "Order", notifyUrl: "https://shop.example/api/payments/perpay/notify", returnUrl: "https://shop.example/payment-result" });
    assert.deepEqual(payment, { mode: "qr", qrCode: "https://qr.alipay.com/fixed-code", paymentOrderNo: "550e8400-e29b-41d4-a716-446655440010", payableAmount: 1235 });
    assert.equal(requests.length, 2);
    assert.equal(new URL(requests[1]!.url).pathname, `/api/public/v1/checkouts/${token}`);
  } finally { globalThis.fetch = originalFetch; }
});

test("PerPay adapter rejects checkout state that cannot render a trusted QR", async () => {
  const originalFetch = globalThis.fetch;
  const secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const token = "pct1_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const states = [
    { payment_instructions: { payable_amount_cents: 1235, currency: "CNY", collection_code_payload: "https://qr.alipay.com/fixed-code with-space" } },
    { payment_instructions: { payable_amount_cents: 1234, currency: "CNY", collection_code_payload: "https://qr.alipay.com/fixed-code" } },
    { payment_instructions: null },
  ];
  try {
    for (const state of states) {
      let requestCount = 0;
      globalThis.fetch = async (input, init) => {
        requestCount += 1;
        const request = new Request(input, init);
        if (request.url.endsWith("/api/v1/orders")) return new Response(JSON.stringify({ data: { order_id: "550e8400-e29b-41d4-a716-446655440011", merchant_order_no: "ORD-PP-INVALID", currency: "CNY", checkout: { token, checkout_url: `https://perpay.example/checkout/${token}` } } }), { status: 200, headers: { "content-type": "application/json" } });
        return new Response(JSON.stringify({ data: { merchant_order_no: "ORD-PP-INVALID", requested_amount_cents: 1234, currency: "CNY", ...state, checkout: { status: "OPEN" }, payment: { status: "UNPAID" } } }), { status: 200, headers: { "content-type": "application/json" } });
      };
      const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: secret, webhookSecret: secret, notifyUrl: "", returnUrl: "" });
      await assert.rejects(() => adapter.create({ orderNo: "ORD-PP-INVALID", amount: 1234, subject: "Order", notifyUrl: "", returnUrl: "" }), /PERPAY_CREATE_CHECKOUT_STATE_INVALID/);
      assert.equal(requestCount, 2);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test("PerPay webhook verifies raw bytes and maps confirmed events", async () => {
  const secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const rawBody = JSON.stringify({ schema: "perpay:outbox-event:v2", event_id: "550e8400-e29b-41d4-a716-446655440001", event_type: "PAYMENT_CONFIRMED", order_id: "550e8400-e29b-41d4-a716-446655440002", merchant_order_no: "ORD-PP-2", currency: "CNY", payment_status: "CONFIRMED", requested_amount_cents: 500, payable_amount_cents: 501, received_amount_cents: 501 });
  const digest = createHash("sha256").update(rawBody).digest("hex");
  const keyId = "550e8400-e29b-41d4-a716-446655440003";
  const deliveryId = "550e8400-e29b-41d4-a716-446655440004";
  const eventId = "550e8400-e29b-41d4-a716-446655440001";
  const timestamp = String(Date.now());
  const attempt = "1";
  const signature = `v1=${createHmac("sha256", Buffer.from(secret, "base64url")).update(["perpay:webhook:v1", keyId, timestamp, deliveryId, eventId, attempt, digest].join("\n")).digest("hex")}`;
  const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: secret, webhookSecret: secret, notifyUrl: "https://shop.example/api/payments/perpay/notify", returnUrl: "https://shop.example/payment-result" });
  const result = await adapter.verify({ payload: {}, rawBody, rawBodyBytes: new TextEncoder().encode(rawBody), headers: new Headers({ "X-PerPay-Webhook-Version": "1", "X-PerPay-Webhook-Key-Id": keyId, "X-PerPay-Webhook-Timestamp": timestamp, "X-PerPay-Webhook-Delivery-Id": deliveryId, "X-PerPay-Webhook-Event-Id": eventId, "X-PerPay-Webhook-Attempt": attempt, "X-PerPay-Webhook-Signature": signature }) });
  assert.deepEqual(result, { provider: "PERPAY", verified: true, orderNo: "ORD-PP-2", paymentOrderNo: "550e8400-e29b-41d4-a716-446655440002", amount: 500, currency: "CNY", status: "PAID", message: "PERPAY_WEBHOOK" });
});

test("PerPay webhook accepts any positive manual settlement amount", async () => {
  const secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const keyId = "550e8400-e29b-41d4-a716-446655440043";
  const deliveryId = "550e8400-e29b-41d4-a716-446655440044";
  const timestamp = String(Date.now());
  const attempt = "1";
  const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: secret, webhookSecret: secret, notifyUrl: "", returnUrl: "" });

  const verify = async (paymentBasis: "MANUAL" | "INFERRED", receivedAmount: number, eventId: string) => {
    const rawBody = JSON.stringify({ schema: "perpay:outbox-event:v2", event_id: eventId, event_type: "PAYMENT_CONFIRMED", order_id: "550e8400-e29b-41d4-a716-446655440042", merchant_order_no: "ORD-PP-MANUAL", currency: "CNY", payment_status: "CONFIRMED", payment_basis: paymentBasis, requested_amount_cents: 10_000, payable_amount_cents: 10_005, received_amount_cents: receivedAmount });
    const digest = createHash("sha256").update(rawBody).digest("hex");
    const signature = `v1=${createHmac("sha256", Buffer.from(secret, "base64url")).update(["perpay:webhook:v1", keyId, timestamp, deliveryId, eventId, attempt, digest].join("\n")).digest("hex")}`;
    return adapter.verify({ payload: {}, rawBody, rawBodyBytes: new TextEncoder().encode(rawBody), headers: new Headers({ "X-PerPay-Webhook-Version": "1", "X-PerPay-Webhook-Key-Id": keyId, "X-PerPay-Webhook-Timestamp": timestamp, "X-PerPay-Webhook-Delivery-Id": deliveryId, "X-PerPay-Webhook-Event-Id": eventId, "X-PerPay-Webhook-Attempt": attempt, "X-PerPay-Webhook-Signature": signature }) });
  };

  const expected = { provider: "PERPAY", verified: true, orderNo: "ORD-PP-MANUAL", paymentOrderNo: "550e8400-e29b-41d4-a716-446655440042", amount: 10_000, currency: "CNY", status: "PAID", message: "PERPAY_WEBHOOK" };
  assert.deepEqual(await verify("MANUAL", 10_001, "550e8400-e29b-41d4-a716-446655440041"), expected);
  assert.deepEqual(await verify("MANUAL", 9_999, "550e8400-e29b-41d4-a716-446655440046"), expected);
  const inferred = await verify("INFERRED", 10_001, "550e8400-e29b-41d4-a716-446655440045");
  assert.equal(inferred.verified, false);
  assert.equal(inferred.message, "PERPAY_WEBHOOK_AMOUNT_INVALID");
  for (const [receivedAmount, eventId] of [[0, "550e8400-e29b-41d4-a716-446655440047"], [-1, "550e8400-e29b-41d4-a716-446655440048"]] as const) {
    const invalid = await verify("MANUAL", receivedAmount, eventId);
    assert.equal(invalid.verified, false);
    assert.equal(invalid.message, "PERPAY_WEBHOOK_AMOUNT_INVALID");
  }
});

test("PerPay refund webhook is acknowledged without payment amount matching", async () => {
  const secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const rawBody = JSON.stringify({ schema: "perpay:outbox-event:v2", event_id: "550e8400-e29b-41d4-a716-446655440011", event_type: "REFUND_UPDATED", order_id: "550e8400-e29b-41d4-a716-446655440012", merchant_order_no: "ORD-PP-REFUND", currency: "CNY", refund_status: "PARTIAL" });
  const digest = createHash("sha256").update(rawBody).digest("hex");
  const keyId = "550e8400-e29b-41d4-a716-446655440013";
  const deliveryId = "550e8400-e29b-41d4-a716-446655440014";
  const eventId = "550e8400-e29b-41d4-a716-446655440011";
  const timestamp = String(Date.now());
  const attempt = "1";
  const signature = `v1=${createHmac("sha256", Buffer.from(secret, "base64url")).update(["perpay:webhook:v1", keyId, timestamp, deliveryId, eventId, attempt, digest].join("\n")).digest("hex")}`;
  const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: secret, webhookSecret: secret, notifyUrl: "https://shop.example/api/payments/perpay/notify", returnUrl: "https://shop.example/payment-result" });
  const result = await adapter.verify({ payload: {}, rawBody, rawBodyBytes: new TextEncoder().encode(rawBody), headers: new Headers({ "X-PerPay-Webhook-Version": "1", "X-PerPay-Webhook-Key-Id": keyId, "X-PerPay-Webhook-Timestamp": timestamp, "X-PerPay-Webhook-Delivery-Id": deliveryId, "X-PerPay-Webhook-Event-Id": eventId, "X-PerPay-Webhook-Attempt": attempt, "X-PerPay-Webhook-Signature": signature }) });
  assert.deepEqual(result, { provider: "PERPAY", verified: true, orderNo: "ORD-PP-REFUND", paymentOrderNo: "550e8400-e29b-41d4-a716-446655440012", currency: "CNY", status: "PENDING", message: "PERPAY_REFUND_UPDATED" });
});

test("PerPay query does not mark a confirmed order paid without received amount", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ data: { order_id: "550e8400-e29b-41d4-a716-446655440020", merchant_order_no: "ORD-PP-Q1", currency: "CNY", requested_amount_cents: 100, payable_amount_cents: 101, received_amount_cents: null, payment: { status: "CONFIRMED" } } }), { status: 200, headers: { "content-type": "application/json" } });
  try {
    const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", webhookSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", notifyUrl: "", returnUrl: "" });
    const result = await adapter.query!({ orderNo: "ORD-PP-Q1", amount: 100 });
    assert.deepEqual(result, { provider: "PERPAY", verified: false, orderNo: "ORD-PP-Q1", paymentOrderNo: "550e8400-e29b-41d4-a716-446655440020", status: "PENDING", message: "PERPAY_QUERY_FAILED" });
  } finally { globalThis.fetch = originalFetch; }
});

test("PerPay rejects string amounts in signed callbacks", async () => {
  const secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const rawBody = JSON.stringify({ schema: "perpay:outbox-event:v2", event_id: "550e8400-e29b-41d4-a716-446655440021", event_type: "PAYMENT_CONFIRMED", order_id: "550e8400-e29b-41d4-a716-446655440022", merchant_order_no: "ORD-PP-TYPE", currency: "CNY", payment_status: "CONFIRMED", requested_amount_cents: "100", payable_amount_cents: "101", received_amount_cents: "101" });
  const keyId = "550e8400-e29b-41d4-a716-446655440023";
  const deliveryId = "550e8400-e29b-41d4-a716-446655440024";
  const timestamp = String(Date.now());
  const attempt = "1";
  const digest = createHash("sha256").update(rawBody).digest("hex");
  const signature = `v1=${createHmac("sha256", Buffer.from(secret, "base64url")).update(["perpay:webhook:v1", keyId, timestamp, deliveryId, "550e8400-e29b-41d4-a716-446655440021", attempt, digest].join("\n")).digest("hex")}`;
  const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: secret, webhookSecret: secret, notifyUrl: "", returnUrl: "" });
  const result = await adapter.verify({ payload: {}, rawBody, rawBodyBytes: new TextEncoder().encode(rawBody), headers: new Headers({ "X-PerPay-Webhook-Version": "1", "X-PerPay-Webhook-Key-Id": keyId, "X-PerPay-Webhook-Timestamp": timestamp, "X-PerPay-Webhook-Delivery-Id": deliveryId, "X-PerPay-Webhook-Event-Id": "550e8400-e29b-41d4-a716-446655440021", "X-PerPay-Webhook-Attempt": attempt, "X-PerPay-Webhook-Signature": signature }) });
  assert.equal(result.verified, false);
  assert.equal(result.message, "PERPAY_WEBHOOK_AMOUNT_INVALID");
});

test("PerPay rejects tampered, stale, and malformed webhook requests", async () => {
  const secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const event = { schema: "perpay:outbox-event:v2", event_id: "550e8400-e29b-41d4-a716-446655440031", event_type: "PAYMENT_CONFIRMED", order_id: "550e8400-e29b-41d4-a716-446655440032", merchant_order_no: "ORD-PP-SIG", currency: "CNY", payment_status: "CONFIRMED", requested_amount_cents: 100, payable_amount_cents: 101, received_amount_cents: 101 };
  const rawBody = JSON.stringify(event);
  const keyId = "550e8400-e29b-41d4-a716-446655440033";
  const deliveryId = "550e8400-e29b-41d4-a716-446655440034";
  const eventId = event.event_id;
  const attempt = "1";
  const sign = (body: string, ts: string) => `v1=${createHmac("sha256", Buffer.from(secret, "base64url")).update(["perpay:webhook:v1", keyId, ts, deliveryId, eventId, attempt, createHash("sha256").update(body).digest("hex")].join("\n")).digest("hex")}`;
  const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: secret, webhookSecret: secret, notifyUrl: "", returnUrl: "" });
  const validHeaders = (timestamp: string, signature: string) => new Headers({ "X-PerPay-Webhook-Version": "1", "X-PerPay-Webhook-Key-Id": keyId, "X-PerPay-Webhook-Timestamp": timestamp, "X-PerPay-Webhook-Delivery-Id": deliveryId, "X-PerPay-Webhook-Event-Id": eventId, "X-PerPay-Webhook-Attempt": attempt, "X-PerPay-Webhook-Signature": signature });
  const now = String(Date.now());
  const tampered = await adapter.verify({ payload: {}, rawBody: rawBody + " ", rawBodyBytes: new TextEncoder().encode(rawBody + " "), headers: validHeaders(now, sign(rawBody, now)) });
  assert.equal(tampered.verified, false);
  const staleTimestamp = String(Date.now() - 301_000);
  const stale = await adapter.verify({ payload: {}, rawBody, rawBodyBytes: new TextEncoder().encode(rawBody), headers: validHeaders(staleTimestamp, sign(rawBody, staleTimestamp)) });
  assert.equal(stale.message, "PERPAY_WEBHOOK_INVALID");
  const malformed = await adapter.verify({ payload: {}, rawBody: "{", rawBodyBytes: new TextEncoder().encode("{"), headers: validHeaders(now, sign("{", now)) });
  assert.equal(malformed.message, "PERPAY_WEBHOOK_INVALID");
});

test("PerPay create rejects redirects and non-JSON responses", async () => {
  const originalFetch = globalThis.fetch;
  const config = { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", webhookSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", notifyUrl: "", returnUrl: "" };
  try {
    const adapter = createProviderAdapter("PERPAY", config);
    globalThis.fetch = async () => new Response(null, { status: 302, headers: { location: "https://evil.example" } });
    await assert.rejects(() => adapter.create({ orderNo: "ORD-PP-HTTP", amount: 100, subject: "Order", notifyUrl: "", returnUrl: "" }), /PERPAY_REDIRECT_REJECTED/);
    globalThis.fetch = async () => new Response("not-json", { status: 200, headers: { "content-type": "text/plain" } });
    await assert.rejects(() => adapter.create({ orderNo: "ORD-PP-HTTP", amount: 100, subject: "Order", notifyUrl: "", returnUrl: "" }), /PERPAY_INVALID_RESPONSE/);
  } finally { globalThis.fetch = originalFetch; }
});

test("PerPay create surfaces a redacted provider error code", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: "return_url_not_allowed", message: "sensitive details omitted" } }), { status: 422, headers: { "content-type": "application/json" } });
  try {
    const adapter = createProviderAdapter("PERPAY", { schemaVersion: 1, baseUrl: "https://perpay.example", apiSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", webhookSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", notifyUrl: "https://shop.example/api/payments/perpay/notify", returnUrl: "https://shop.example/payment-result" });
    await assert.rejects(() => adapter.create({ orderNo: "ORD-PP-ERR", amount: 100, subject: "Order", notifyUrl: "https://shop.example/api/payments/perpay/notify", returnUrl: "https://shop.example/payment-result" }), /PERPAY_API_422_RETURN_URL_NOT_ALLOWED/);
  } finally { globalThis.fetch = originalFetch; }
});


const hitpayConfig = {
  schemaVersion: 1,
  environment: "sandbox",
  apiKey: "hitpay-test-api-key",
  webhookSalt: "hitpay-test-webhook-salt",
  paymentMethods: ["fpx"],
  notifyUrl: "https://shop.example/api/payments/hitpay/notify",
  returnUrl: "https://shop.example/payment-result",
};

test("HitPay creates a hosted MYR payment request restricted to the selected method", async () => {
  const originalFetch = globalThis.fetch;
  let request: Request | null = null;
  globalThis.fetch = async (input, init) => {
    request = new Request(input, init);
    return new Response(JSON.stringify({
      id: "hitpay-request-1",
      amount: "12.34",
      currency: "MYR",
      status: "pending",
      url: "https://securecheckout.sandbox.hit-pay.com/payment-request/checkout",
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const adapter = createProviderAdapter("HITPAY", hitpayConfig);
    const payment = await adapter.create({
      orderNo: "ORD-HITPAY-1",
      amount: 1234,
      subject: "Test order",
      email: "buyer@example.com",
      channel: "fpx",
      notifyUrl: hitpayConfig.notifyUrl,
      returnUrl: hitpayConfig.returnUrl,
    });
    assert.equal(payment.mode, "redirect");
    assert.equal(payment.paymentOrderNo, "hitpay-request-1");
    assert.equal(payment.url, "https://securecheckout.sandbox.hit-pay.com/payment-request/checkout");
    assert.ok(request);
    assert.equal(request!.url, "https://api.sandbox.hit-pay.com/v1/payment-requests");
    assert.equal(request!.headers.get("X-BUSINESS-API-KEY"), hitpayConfig.apiKey);
    const body = new URLSearchParams(await request!.text());
    assert.equal(body.get("amount"), "12.34");
    assert.equal(body.get("currency"), "MYR");
    assert.equal(body.get("payment_methods[]"), "fpx");
    assert.equal(body.get("reference_number"), "ORD-HITPAY-1");
    assert.equal(body.get("email"), "buyer@example.com");
    assert.equal(body.get("allow_repeated_payments"), "false");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HitPay verifies the raw-body HMAC and completed payment details", async () => {
  const adapter = createProviderAdapter("HITPAY", hitpayConfig);
  const rawBody = JSON.stringify({
    id: "hitpay-request-2",
    amount: "45.67",
    currency: "MYR",
    status: "completed",
    reference_number: "ORD-HITPAY-2",
    payments: [{ id: "hitpay-payment-2", status: "succeeded", currency: "myr", amount: "45.67", payment_type: "fpx" }],
  });
  const signature = createHmac("sha256", hitpayConfig.webhookSalt).update(rawBody).digest("hex");
  const headers = new Headers({
    "Hitpay-Signature": signature,
    "Hitpay-Event-Type": "completed",
    "Hitpay-Event-Object": "payment_request",
  });
  const verified = await adapter.verify({ payload: {}, rawBody, headers });
  assert.deepEqual(verified, {
    provider: "HITPAY",
    verified: true,
    orderNo: "ORD-HITPAY-2",
    paymentOrderNo: "hitpay-request-2",
    amount: 4567,
    currency: "MYR",
    status: "PAID",
    message: "HITPAY_WEBHOOK",
  });

  const tampered = await adapter.verify({ payload: {}, rawBody: rawBody.replace("45.67", "45.68"), headers });
  assert.equal(tampered.verified, false);
  assert.equal(tampered.message, "HITPAY_SIGNATURE_INVALID");
});

test("HitPay webhook JSON parsing preserves raw body but ignores nested values", () => {
  const rawBody = JSON.stringify({
    id: "hitpay-request-3",
    reference_number: "ORD-HITPAY-3",
    payments: [{ id: "nested-payment", status: "succeeded" }],
  });
  assert.deepEqual(
    normalizePaymentCallbackPayload("POST", "https://shop.example/api/payments/hitpay/notify", rawBody, "HITPAY"),
    { id: "hitpay-request-3", reference_number: "ORD-HITPAY-3", __raw_body: rawBody },
  );
});

const paymegateConfig = {
  schemaVersion: 1,
  apiKey: "pmg_test_merchant_key",
  webhookSecret: "paymegate-test-webhook-signing-secret",
  currencies: ["AUD", "USD"],
  notifyUrl: "https://sparkpay.my/api/payments/paymegate/notify",
  returnUrl: "https://sparkpay.my/payment-result",
};

test("Paymegate creates a hosted AUD/USD checkout order and uses the per-order back URL", async () => {
  const originalFetch = globalThis.fetch;
  let request: Request | null = null;
  globalThis.fetch = async (input, init) => {
    request = new Request(input, init);
    return new Response(JSON.stringify({
      success: true,
      data: {
        orderUUID: "9cb50d55-9e02-4fc0-a824-277ac39b4144",
        externalId: "ORD-PMG-1",
        amount: "12.34",
        currency: "AUD",
        checkoutUrl: "https://www.paymegate.com/pay/9cb50d55-9e02-4fc0-a824-277ac39b4144",
      },
    }), { status: 201, headers: { "content-type": "application/json" } });
  };
  try {
    const adapter = createProviderAdapter("PAYMEGATE", paymegateConfig);
    const payment = await adapter.create({
      orderNo: "ORD-PMG-1",
      amount: 1234,
      currency: "AUD",
      subject: "Sparkpay order ORD-PMG-1",
      email: "buyer@example.com",
      notifyUrl: paymegateConfig.notifyUrl,
      returnUrl: "https://sparkpay.my/payment-result?orderNo=ORD-PMG-1",
    });
    assert.equal(payment.mode, "redirect");
    assert.equal(payment.paymentOrderNo, "9cb50d55-9e02-4fc0-a824-277ac39b4144");
    assert.equal(payment.url, "https://www.paymegate.com/pay/9cb50d55-9e02-4fc0-a824-277ac39b4144");
    assert.ok(request);
    assert.equal(request!.url, "https://api.paymegate.com/v1/orders");
    assert.equal(request!.headers.get("X-API-Key"), paymegateConfig.apiKey);
    const body = await request!.json() as Record<string, unknown>;
    assert.equal(body.externalId, "ORD-PMG-1");
    assert.equal(body.amount, "12.34");
    assert.equal(body.currency, "AUD");
    assert.deepEqual(body.paymentMethodsKeys, ["*"]);
    assert.equal(body.backUrl, "https://sparkpay.my/payment-result?orderNo=ORD-PMG-1");
    assert.deepEqual(body.metadata, { sparkpayOrderNo: "ORD-PMG-1" });
    assert.deepEqual(body.customer, { email: "buyer@example.com" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Paymegate webhook verifies signed raw body, event identity, settlement and currency", async () => {
  const adapter = createProviderAdapter("PAYMEGATE", paymegateConfig);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const rawBody = JSON.stringify({
    id: "f15068cf-c0ea-4b67-91bb-4c45ec6eac88",
    type: "order.paid",
    orderUUID: "9cb50d55-9e02-4fc0-a824-277ac39b4144",
    transactionUUID: "30569045-9e69-41cb-9083-8ac5e3d76a5e",
    status: "PAID",
    amount: "20.00",
    currency: "USD",
    externalId: "ORD-PMG-2",
    metadata: { cartId: "cart-2" },
  });
  const signature = createHmac("sha256", paymegateConfig.webhookSecret)
    .update(`${timestamp}.${rawBody}`)
    .digest("base64url");
  const headers = new Headers({
    "X-Paymegate-Event": "order.paid",
    "X-Paymegate-Event-Id": "f15068cf-c0ea-4b67-91bb-4c45ec6eac88",
    "X-Paymegate-Timestamp": timestamp,
    "X-Paymegate-Signature": signature,
  });

  const verified = await adapter.verify({ payload: {}, rawBody, headers });
  assert.deepEqual(verified, {
    provider: "PAYMEGATE",
    verified: true,
    orderNo: "ORD-PMG-2",
    paymentOrderNo: "9cb50d55-9e02-4fc0-a824-277ac39b4144",
    amount: 2000,
    currency: "USD",
    eventId: "f15068cf-c0ea-4b67-91bb-4c45ec6eac88",
    status: "PAID",
    message: "PAYMEGATE_WEBHOOK",
  });

  const tampered = await adapter.verify({ payload: {}, rawBody: rawBody.replace("20.00", "20.01"), headers });
  assert.equal(tampered.verified, false);
  assert.equal(tampered.message, "PAYMEGATE_SIGNATURE_INVALID");

  const staleTimestamp = String(Math.floor(Date.now() / 1000) - 600);
  const staleSignature = createHmac("sha256", paymegateConfig.webhookSecret)
    .update(`${staleTimestamp}.${rawBody}`)
    .digest("base64url");
  const stale = await adapter.verify({
    payload: {},
    rawBody,
    headers: new Headers({
      "X-Paymegate-Event": "order.paid",
      "X-Paymegate-Event-Id": "f15068cf-c0ea-4b67-91bb-4c45ec6eac88",
      "X-Paymegate-Timestamp": staleTimestamp,
      "X-Paymegate-Signature": staleSignature,
    }),
  });
  assert.equal(stale.verified, false);
  assert.equal(stale.message, "PAYMEGATE_SIGNATURE_INVALID");
});

test("Paymegate order query confirms only matching provider-settled payments", async () => {
  const originalFetch = globalThis.fetch;
  const orderUUID = "9cb50d55-9e02-4fc0-a824-277ac39b4144";
  let request: Request | null = null;
  globalThis.fetch = async (input, init) => {
    request = new Request(input, init);
    return new Response(JSON.stringify({
      success: true,
      data: {
        orderUUID,
        externalId: "ORD-PMG-QUERY-1",
        amount: "12.34",
        currency: "AUD",
        status: "PAID",
        forced: false,
        transactionRef: "provider_transaction_reference",
        receivingWallet: "0x1111111111111111111111111111111111111111",
        providerPayoutAddress: "0x1111111111111111111111111111111111111111",
        providerTxOut: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        providerTxIn: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        receivedAmount: "12.30",
        receivedCurrency: "USDC",
        platformFeeAmount: "0.10",
        netAmount: "12.30",
        feeCollectionStatus: "PROVIDER_SPLIT",
        paidAt: "2026-12-03T11:30:00.000Z",
      },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  try {
    const adapter = createProviderAdapter("PAYMEGATE", paymegateConfig);
    const result = await adapter.query!({
      orderNo: "ORD-PMG-QUERY-1",
      paymentOrderNo: orderUUID,
      amount: 1234,
      currency: "AUD",
    });

    assert.ok(request);
    assert.equal(request!.method, "GET");
    assert.equal(request!.url, `https://api.paymegate.com/v1/orders/${orderUUID}`);
    assert.equal(request!.headers.get("X-API-Key"), paymegateConfig.apiKey);
    assert.deepEqual(result, {
      provider: "PAYMEGATE",
      verified: true,
      orderNo: "ORD-PMG-QUERY-1",
      paymentOrderNo: orderUUID,
      amount: 1234,
      currency: "AUD",
      status: "PAID",
      message: "PAYMEGATE_API_ORDER_QUERY",
      settlement: {
        receivingWallet: "0x1111111111111111111111111111111111111111",
        providerPayoutAddress: "0x1111111111111111111111111111111111111111",
        providerTxIn: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        providerTxOut: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        receivedAmount: "12.30",
        receivedCurrency: "USDC",
        platformFeeAmount: "0.10",
        netAmount: "12.30",
        feeCollectionStatus: "PROVIDER_SPLIT",
        paidAt: "2026-12-03T11:30:00.000Z",
        forced: false,
      },
    });

    // A manually forced PAID order has no provider-settled transaction and must not
    // be auto-confirmed as a customer payment by the status-query fallback.
    globalThis.fetch = async () => new Response(JSON.stringify({
      success: true,
      data: {
        orderUUID,
        externalId: "ORD-PMG-QUERY-1",
        amount: "12.34",
        currency: "AUD",
        status: "PAID",
        forced: true,
      },
    }), { status: 200, headers: { "content-type": "application/json" } });
    const forced = await adapter.query!({
      orderNo: "ORD-PMG-QUERY-1",
      paymentOrderNo: orderUUID,
      amount: 1234,
      currency: "AUD",
    });
    assert.equal(forced.verified, false);
    assert.equal(forced.status, "PENDING");
    assert.equal(forced.message, "PAYMEGATE_QUERY_FORCED_PAYMENT_NOT_PROVIDER_SETTLED");

    globalThis.fetch = async () => new Response(JSON.stringify({
      success: true,
      data: {
        orderUUID,
        externalId: "ORD-PMG-QUERY-1",
        amount: "12.35",
        currency: "AUD",
        status: "PAID",
        forced: false,
        transactionRef: "provider_transaction_reference",
      },
    }), { status: 200, headers: { "content-type": "application/json" } });
    const mismatch = await adapter.query!({
      orderNo: "ORD-PMG-QUERY-1",
      paymentOrderNo: orderUUID,
      amount: 1234,
      currency: "AUD",
    });
    assert.equal(mismatch.verified, false);
    assert.equal(mismatch.status, "PENDING");
    assert.equal(mismatch.message, "PAYMEGATE_QUERY_ORDER_MISMATCH");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Paymegate callback parser preserves raw JSON and ignores nested metadata values", () => {
  const rawBody = JSON.stringify({
    id: "event-1",
    type: "order.paid",
    externalId: "ORD-PMG-3",
    metadata: { orderNo: "ORD-PMG-3" },
  });
  assert.deepEqual(
    normalizePaymentCallbackPayload("POST", "https://sparkpay.my/api/payments/paymegate/notify", rawBody, "PAYMEGATE"),
    { id: "event-1", type: "order.paid", externalId: "ORD-PMG-3", __raw_body: rawBody },
  );
});

test("Paymegate provider config preserves credentials and only accepts AUD/USD", () => {
  const preserved = JSON.parse(mergePaymentProviderConfig({
    provider: "PAYMEGATE",
    currentConfigJson: JSON.stringify(paymegateConfig),
    values: {
      currencies: ["AUD", "USD"],
      notifyUrl: paymegateConfig.notifyUrl,
      returnUrl: paymegateConfig.returnUrl,
    },
  }));
  assert.equal(preserved.apiKey, paymegateConfig.apiKey);
  assert.equal(preserved.webhookSecret, paymegateConfig.webhookSecret);

  assert.equal(appErrorCode(() => mergePaymentProviderConfig({
    provider: "PAYMEGATE",
    currentConfigJson: JSON.stringify(paymegateConfig),
    values: {
      apiKey: paymegateConfig.apiKey,
      webhookSecret: paymegateConfig.webhookSecret,
      currencies: ["MYR"],
      notifyUrl: paymegateConfig.notifyUrl,
      returnUrl: paymegateConfig.returnUrl,
    },
  })), "PAYMENT_CONFIG_INVALID");
});



test("Paymegate reuses a configured product UUID and overrides amount/currency per SKU order", async () => {
  const originalFetch = globalThis.fetch;
  let request: Request | null = null;
  globalThis.fetch = async (input, init) => {
    request = new Request(input, init);
    return new Response(JSON.stringify({
      success: true,
      data: {
        orderUUID: "9cb50d55-9e02-4fc0-a824-277ac39b4144",
        externalId: "ORD-DOUYIN-USD-100",
        amount: "3.75",
        currency: "USD",
        checkoutUrl: "https://www.paymegate.com/pay/9cb50d55-9e02-4fc0-a824-277ac39b4144",
      },
    }), { status: 201, headers: { "content-type": "application/json" } });
  };
  try {
    const productUUID = "8bc96020-f910-4e20-8e84-b7af5f13d101";
    const adapter = createProviderAdapter("PAYMEGATE", { ...paymegateConfig, productUUID });
    await adapter.create({
      orderNo: "ORD-DOUYIN-USD-100",
      amount: 375,
      currency: "USD",
      subject: "Douyin 100 Diamonds",
      email: "buyer@example.com",
      notifyUrl: paymegateConfig.notifyUrl,
      returnUrl: paymegateConfig.returnUrl,
    });
    const body = await request!.json() as Record<string, unknown>;
    assert.equal(body.productUUID, productUUID);
    assert.equal(body.amount, "3.75");
    assert.equal(body.currency, "USD");
    assert.equal(body.externalId, "ORD-DOUYIN-USD-100");
    assert.equal("paymentMethodsKeys" in body, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Paymegate config accepts an optional valid product UUID and rejects invalid UUIDs", () => {
  const valid = mergePaymentProviderConfig({
    provider: "PAYMEGATE",
    currentConfigJson: JSON.stringify(paymegateConfig),
    values: {
      productUUID: "8bc96020-f910-4e20-8e84-b7af5f13d101",
      currencies: ["USD"],
      notifyUrl: paymegateConfig.notifyUrl,
      returnUrl: paymegateConfig.returnUrl,
    },
  });
  assert.equal(JSON.parse(valid).productUUID, "8bc96020-f910-4e20-8e84-b7af5f13d101");

  assert.equal(appErrorCode(() => mergePaymentProviderConfig({
    provider: "PAYMEGATE",
    currentConfigJson: JSON.stringify(paymegateConfig),
    values: {
      productUUID: "douyin",
      currencies: ["USD"],
      notifyUrl: paymegateConfig.notifyUrl,
      returnUrl: paymegateConfig.returnUrl,
    },
  })), "PAYMENT_CONFIG_INVALID");
});
