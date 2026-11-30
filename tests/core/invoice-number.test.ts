import assert from "node:assert/strict";

// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { afterEach, test } from "bun:test";
import { ensureOrderInvoiceNo, ensureOrderInvoiceSnapshot } from "../../server/accounting/invoice.ts";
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


test("paid invoices persist one immutable JSON snapshot for monthly PDF export", async () => {
  const context = createTestDatabase();
  databases.push(context);
  const orderId = createPaidOrder(context.sqlite, "INV-SNAPSHOT-1");
  const orderColumns = new Set(
    (context.sqlite.query('PRAGMA table_info("order")').all() as Array<{ name: string }>).map((column) => column.name),
  );
  for (const [name, definition] of [
    ["paymentReference", "text"],
    ["paymentMethodKind", "text NOT NULL DEFAULT 'GATEWAY'"],
    ["taxType", "text NOT NULL DEFAULT 'None'"],
    ["sstApplicable", "integer NOT NULL DEFAULT 0"],
    ["sstAmountMyrCents", "integer NOT NULL DEFAULT 0"],
    ["localTaxCollectedMyrCents", "integer NOT NULL DEFAULT 0"],
    ["taxExemptReason", "text"],
  ] as const) {
    if (!orderColumns.has(name)) context.sqlite.exec(`ALTER TABLE "order" ADD COLUMN "${name}" ${definition}`);
  }
  context.sqlite.exec(`
    CREATE TABLE acctReceiptProfile (
      id integer PRIMARY KEY NOT NULL DEFAULT 1,
      businessName text NOT NULL,
      registrationNo text,
      tin text,
      businessAddress text,
      businessEmail text,
      businessPhone text,
      sstRegistrationNo text,
      updatedAt integer NOT NULL,
      updatedBy text
    );
    CREATE TABLE acctInvoice (
      invoiceId text PRIMARY KEY NOT NULL,
      invoiceNo text NOT NULL UNIQUE,
      orderId integer NOT NULL UNIQUE,
      issuedAt integer NOT NULL,
      amountMinor integer NOT NULL,
      currency text NOT NULL DEFAULT 'MYR',
      status text NOT NULL DEFAULT 'ISSUED',
      voidReason text,
      snapshotJson text NOT NULL,
      createdAt integer NOT NULL,
      createdBy text
    );
  `);
  context.sqlite.query("INSERT INTO acctReceiptProfile (id, businessName, updatedAt) VALUES (1, 'Sparkpay Digital Services', ?)").run(Date.now());

  const issuedAt = new Date("2026-11-28T04:00:00.000Z");
  const invoiceNo = await ensureOrderInvoiceSnapshot(context.database, orderId, issuedAt);
  assert.equal(invoiceNo, "INV-2026-000001");
  const first = context.sqlite.query("SELECT invoiceNo, snapshotJson FROM acctInvoice WHERE orderId = ?").get(orderId) as { invoiceNo: string; snapshotJson: string };
  const snapshot = JSON.parse(first.snapshotJson) as { invoiceNo: string; documentType: string; items: Array<{ description: string }>; totalMinor: number };
  assert.equal(snapshot.invoiceNo, invoiceNo);
  assert.equal(snapshot.documentType, "INVOICE");
  assert.equal(snapshot.items[0]?.description, "Invoice test");
  assert.equal(snapshot.totalMinor, 100);

  context.sqlite.query('UPDATE "order" SET productNameSnapshot = ? WHERE id = ?').run("Changed product name", orderId);
  assert.equal(await ensureOrderInvoiceSnapshot(context.database, orderId, issuedAt), invoiceNo);
  const rows = context.sqlite.query("SELECT snapshotJson FROM acctInvoice WHERE orderId = ?").all(orderId) as Array<{ snapshotJson: string }>;
  assert.equal(rows.length, 1);
  assert.equal((JSON.parse(rows[0]!.snapshotJson) as typeof snapshot).items[0]?.description, "Invoice test");
});
