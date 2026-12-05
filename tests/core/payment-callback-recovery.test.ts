import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { afterEach, test } from "bun:test";
import { createHash } from "node:crypto";
import { createOrder } from "../../server/order/service";
import { PaymentCallbackService } from "../../server/payment/callback-service";
import { buildPaymentWebhookEventKey } from "../../server/payment/webhook-events";
import { createTestDatabase } from "../helpers/sqlite-d1";

const databases: Array<ReturnType<typeof createTestDatabase>> = [];

afterEach(() => {
  while (databases.length) databases.pop()!.close();
});

test("a duplicate paid webhook replays confirmation if the first invocation stopped after claiming the event", async () => {
  const context = createTestDatabase({ fullAccountingSchema: true });
  databases.push(context);
  const now = Date.now();
  context.sqlite.query(
    "INSERT INTO siteSetting (id, siteName, siteUrl, registrationEnabled, timezone, createdAt, updatedAt) VALUES (1, 'Core Shop', 'https://shop.example.com', 1, 'Asia/Kuala_Lumpur', ?, ?)",
  ).run(now, now);
  context.sqlite.query(
    "INSERT INTO product_v2 (name, slug, status, sort, createdAt, updatedAt) VALUES ('Callback recovery product', 'callback-recovery', 'ACTIVE', 0, ?, ?)",
  ).run(now, now);
  const product = context.sqlite.query("SELECT id FROM product_v2 WHERE slug = 'callback-recovery'").get() as { id: number };
  context.sqlite.query(
    "INSERT INTO productSku (productId, name, price, status, deliveryType, fixedDeliveryContent, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (?, 'Default', 1000, 'ACTIVE', 'FIXED_CARD', 'LICENSE-CALLBACK-001', 1, 1, 0, ?, ?)",
  ).run(product.id, now, now);

  const config = {
    schemaVersion: 1,
    baseUrl: "https://epay.example",
    pid: "1000",
    key: "epay-test-secret",
    epayChannels: ["alipay"],
    notifyUrl: "https://shop.example.com/api/payments/epay/notify",
    returnUrl: "https://shop.example.com/payment-result",
  };
  context.sqlite.query(
    "INSERT INTO paymentProvider (provider, name, isEnabled, sort, configJson, createdAt, updatedAt) VALUES ('EPAY', 'Test Epay', 1, 0, ?, ?, ?)",
  ).run(JSON.stringify(config), now, now);

  const created = await createOrder(context.database, {
    productId: product.id,
    productSkuId: (context.sqlite.query("SELECT id FROM productSku WHERE productId = ?").get(product.id) as { id: number }).id,
    quantity: 1,
    paymentProvider: "EPAY",
    paymentChannel: "alipay",
    contactType: "EMAIL",
    contactValue: "buyer@example.com",
  }, null);

  context.sqlite.query(
    "INSERT INTO paymentAttempt (orderId, provider, channel, paymentOrderNo, status, createdAt, updatedAt) VALUES (?, 'EPAY', 'alipay', ?, 'PENDING', ?, ?)",
  ).run(created.id, created.orderNo, now, now);

  const basePayload: Record<string, string> = {
    pid: "1000",
    trade_no: "EPAY-TRADE-CALLBACK-RECOVERY",
    out_trade_no: created.orderNo,
    type: "alipay",
    money: "10.00",
    trade_status: "TRADE_SUCCESS",
  };
  const canonical = Object.entries(basePayload)
    .filter(([, value]) => value !== "")
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  const payload = {
    ...basePayload,
    sign: createHash("md5").update(canonical + config.key).digest("hex"),
    sign_type: "MD5",
  };

  // Simulate a prior Worker invocation that inserted the idempotency row,
  // then terminated before it could mark the order paid.
  const eventKey = await buildPaymentWebhookEventKey({
    provider: "EPAY",
    orderNo: created.orderNo,
    paymentOrderNo: basePayload.trade_no,
    status: "PAID",
    amount: created.amount,
  });
  context.sqlite.query(
    "INSERT INTO paymentWebhookEvent (eventKey, provider, orderNo, orderId, paymentStatus, createdAt) VALUES (?, 'EPAY', ?, ?, 'PAID', ?)",
  ).run(eventKey, created.orderNo, created.id, now);

  const response = await new PaymentCallbackService(context.database).handle("EPAY", { payload });

  assert.deepEqual(response, { body: "success", contentType: "text/plain", status: 200 });
  assert.deepEqual(
    context.sqlite.query("SELECT status, paymentStatus, deliveryStatus FROM `order` WHERE id = ?").get(created.id),
    { status: "DELIVERED", paymentStatus: "PAID", deliveryStatus: "DELIVERED" },
  );
  assert.deepEqual(
    context.sqlite.query("SELECT status FROM paymentAttempt WHERE orderId = ?").get(created.id),
    { status: "PAID" },
  );
  assert.equal(
    context.sqlite.query("SELECT COUNT(*) AS count FROM orderDelivery WHERE orderId = ? AND status = 'SUCCESS'").get(created.id)?.count,
    1,
  );
});
