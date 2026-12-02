// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { expect, test } from "bun:test";
import { createObligationsForOrder } from "../../server/accounting/tax-service.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

test("creates an open tax obligation from an active product tax link", async () => {
  const context = createTestDatabase({ fullAccountingSchema: true });
  try {
    const now = Date.now();
    context.sqlite.query(
      "INSERT INTO product_v2 (name, slug, status, sort, createdAt, updatedAt) VALUES ('Taxable product', 'taxable-product', 'ACTIVE', 0, ?, ?)",
    ).run(now, now);
    const product = context.sqlite.query("SELECT id FROM product_v2 WHERE slug = 'taxable-product'").get() as { id: number };

    context.sqlite.query(
      "INSERT INTO tax_type (id, code, name, defaultRatePercent, calcBasis, cycleDays, dueDaysAfterPeriodEnd, reminderDaysBefore, isActive, sort, createdAt, updatedAt) VALUES (1, 'SST', 'Sales and Service Tax', 8, 'GROSS_REVENUE', 60, 30, '14,7,3,1', 1, 0, ?, ?)",
    ).run(now, now);
    context.sqlite.query(
      "INSERT INTO product_tax (productId, taxTypeId, ratePercentOverride, isRequired) VALUES (?, 1, NULL, 1)",
    ).run(product.id);

    const inserted = await createObligationsForOrder(context.database, {
      orderId: "INV-2026-000001",
      productId: product.id,
      transactionDateMs: now,
      revenueMyr: 100,
    });

    expect(inserted).toBe(1);
    const obligation = context.sqlite.query(
      "SELECT orderId, productId, taxTypeId, revenueMyr, ratePercent, taxAmountMyr, status FROM tax_obligation WHERE orderId = 'INV-2026-000001'",
    ).get() as {
      orderId: string;
      productId: number;
      taxTypeId: number;
      revenueMyr: number;
      ratePercent: number;
      taxAmountMyr: number;
      status: string;
    };
    expect(obligation).toMatchObject({
      orderId: "INV-2026-000001",
      productId: product.id,
      taxTypeId: 1,
      revenueMyr: 100,
      ratePercent: 8,
      taxAmountMyr: 8,
      status: "Open",
    });
  } finally {
    context.close();
  }
});
