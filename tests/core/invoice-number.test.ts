import assert from "node:assert/strict";

// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { afterEach, test } from "bun:test";
import { ensureOrderInvoiceNo } from "../../server/accounting/invoice.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

const databases: Array<ReturnType<typeof createTestDatabase>> = [];

afterEach(() => {
  while (databases.length) databases.pop()!.close();
});

function createPaidOrder(sqlite: ReturnType<typeof createTestDatabase>["sqlite"], orderNo: string) {
  const now = Date.now();
  sqlite.query(`
    INSERT INTO "order" (
      orderNo, productNameSnapshot, unitPrice, quantity, amount, contactType,
      paymentProvider, deliveryTypeSnapshot, physicalStockReserved,
      status, paymentStatus, deliveryStatus, paidAt, createdAt, updatedAt
    ) VALUES (?, 'Invoice test', 100, 1, 100, 'EMAIL',
      'ALIPAY', 'SUPPLIER', 0, 'PAID', 'PAID', 'NOT_DELIVERED', ?, ?, ?)
  `).run(orderNo, now, now, now);
  return (sqlite.query('SELECT id FROM "order" WHERE orderNo = ?').get(orderNo) as { id: number }).id;
}

test("paid-order invoice assignment does not create gaps on concurrent retries", async () => {
  const context = createTestDatabase();
  databases.push(context);
  const firstOrderId = createPaidOrder(context.sqlite, "INV-TEST-1");
  const secondOrderId = createPaidOrder(context.sqlite, "INV-TEST-2");

  const first = await Promise.all(
    Array.from({ length: 25 }, () => ensureOrderInvoiceNo(
      context.database,
      firstOrderId,
      new Date("2026-11-28T04:00:00.000Z"),
    )),
  );
  const second = await ensureOrderInvoiceNo(
    context.database,
    secondOrderId,
    new Date("2026-11-28T04:00:00.000Z"),
  );

  assert.equal(new Set(first).size, 1);
  assert.equal(first[0], "INV-2026-000001");
  assert.equal(second, "INV-2026-000002");
  assert.deepEqual(
    context.sqlite.query('SELECT invoiceNo FROM "order" ORDER BY invoiceNo').all(),
    [{ invoiceNo: "INV-2026-000001" }, { invoiceNo: "INV-2026-000002" }],
  );
});

test("invoice sequence resets at the Malaysia calendar year boundary", async () => {
  const context = createTestDatabase();
  databases.push(context);
  const firstOrderId = createPaidOrder(context.sqlite, "INV-TEST-2026");
  const secondOrderId = createPaidOrder(context.sqlite, "INV-TEST-2027");

  assert.equal(
    await ensureOrderInvoiceNo(context.database, firstOrderId, new Date("2026-12-31T15:59:00.000Z")),
    "INV-2026-000001",
  );
  assert.equal(
    await ensureOrderInvoiceNo(context.database, secondOrderId, new Date("2026-12-31T16:30:00.000Z")),
    "INV-2027-000001",
  );
});

test("unpaid orders do not consume invoice numbers", async () => {
  const context = createTestDatabase();
  databases.push(context);
  const now = Date.now();
  context.sqlite.query(`
    INSERT INTO "order" (
      orderNo, productNameSnapshot, unitPrice, quantity, amount, contactType,
      paymentProvider, deliveryTypeSnapshot, physicalStockReserved,
      status, paymentStatus, deliveryStatus, createdAt, updatedAt
    ) VALUES ('INV-TEST-UNPAID', 'Invoice test', 100, 1, 100, 'EMAIL',
      'ALIPAY', 'SUPPLIER', 0, 'PENDING', 'UNPAID', 'NOT_DELIVERED', ?, ?)
  `).run(now, now);
  const orderId = (context.sqlite.query('SELECT id FROM "order" WHERE orderNo = ?').get("INV-TEST-UNPAID") as { id: number }).id;

  assert.equal(await ensureOrderInvoiceNo(context.database, orderId), null);
  assert.equal((context.sqlite.query('SELECT COUNT(*) AS count FROM "invoiceSequence"').get() as { count: number }).count, 0);
});
