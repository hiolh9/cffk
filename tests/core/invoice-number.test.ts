import assert from "node:assert/strict";

// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { afterEach, test } from "bun:test";
import { ensureOrderInvoiceNo } from "../../server/accounting/invoice.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

const databases: Array<ReturnType<typeof createTestDatabase>> = [];

afterEach(() => {
  while (databases.length) databases.pop()!.close();
});

function createPaidOrder(sqlite: ReturnType<typeof createTestDatabase>["sqlite"], id: number, paidAt: number) {
  sqlite.query(`
    INSERT INTO "order" (
      orderNo, productNameSnapshot, unitPrice, quantity, amount, contactType,
      paymentProvider, deliveryTypeSnapshot, physicalStockReserved,
      status, paymentStatus, deliveryStatus, paidAt, createdAt, updatedAt
    ) VALUES (?, 'Invoice test', 100, 1, 100, 'EMAIL',
      'ALIPAY', 'SUPPLIER', 0, 'PAID', 'PAID', 'NOT_DELIVERED', ?, ?, ?)
  `).run(`INV-TEST-${id}`, paidAt, paidAt, paidAt);
  const row = sqlite.query('SELECT id FROM `order` WHERE orderNo = ?').get(`INV-TEST-${id}`) as { id: number };
  return row.id;
}

test("paid-order invoice assignment is consecutive under concurrent retries", async () => {
  const context = createTestDatabase();
  databases.push(context);
  const paidAt = Date.parse("2026-11-28T04:00:00.000Z");
  const firstOrderId = createPaidOrder(context.sqlite, 1, paidAt);
  const secondOrderId = createPaidOrder(context.sqlite, 2, paidAt);

  const first = await Promise.all(
    Array.from({ length: 25 }, () => ensureOrderInvoiceNo(context.database, firstOrderId)),
  );
  const second = await ensureOrderInvoiceNo(context.database, secondOrderId);

  assert.equal(new Set(first).size, 1);
  assert.equal(first[0], "INV-2026-000001");
  assert.equal(second, "INV-2026-000002");
  assert.deepEqual(
    context.sqlite.query('SELECT invoiceNo FROM `order` ORDER BY invoiceNo').all(),
    [{ invoiceNo: "INV-2026-000001" }, { invoiceNo: "INV-2026-000002" }],
  );
});

test("invoice numbering uses the Malaysia paid date and keeps yearly sequences independent", async () => {
  const context = createTestDatabase();
  databases.push(context);
  const beforeYearEnd = createPaidOrder(context.sqlite, 3, Date.parse("2026-12-31T15:59:00.000Z"));
  const afterYearEnd = createPaidOrder(context.sqlite, 4, Date.parse("2026-12-31T16:30:00.000Z"));

  assert.equal(await ensureOrderInvoiceNo(context.database, beforeYearEnd), "INV-2026-000001");
  assert.equal(await ensureOrderInvoiceNo(context.database, afterYearEnd), "INV-2027-000001");
  assert.equal(context.sqlite.query('SELECT COUNT(*) AS count FROM "invoiceSequence"').get() && (context.sqlite.query('SELECT COUNT(*) AS count FROM "invoiceSequence"').get() as {count:number}).count, 2);
});

test("unpaid orders do not consume invoice numbers", async () => {
  const context = createTestDatabase();
  databases.push(context);
  context.sqlite.query(`
    INSERT INTO "order" (
      orderNo, productNameSnapshot, unitPrice, quantity, amount, contactType,
      paymentProvider, deliveryTypeSnapshot, physicalStockReserved,
      status, paymentStatus, deliveryStatus, createdAt, updatedAt
    ) VALUES ('INV-TEST-UNPAID', 'Invoice test', 100, 1, 100, 'EMAIL',
      'ALIPAY', 'SUPPLIER', 0, 'PENDING', 'UNPAID', 'NOT_DELIVERED', ?, ?)
  `).run(Date.now(), Date.now());
  const row = context.sqlite.query('SELECT id FROM `order` WHERE orderNo = ?').get("INV-TEST-UNPAID") as { id: number };

  assert.equal(await ensureOrderInvoiceNo(context.database, row.id), null);
  assert.equal((context.sqlite.query('SELECT COUNT(*) AS count FROM "invoiceSequence"').get() as {count:number}).count, 0);
});
