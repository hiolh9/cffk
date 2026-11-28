import assert from "node:assert/strict";

// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { afterEach, test } from "bun:test";
import { allocateInvoiceNo } from "../../server/accounting/invoice.ts";
import { createTestDatabase } from "../helpers/sqlite-d1.ts";

const databases: Array<ReturnType<typeof createTestDatabase>> = [];

afterEach(() => {
  while (databases.length) databases.pop()!.close();
});

test("invoice numbers are unique under concurrent allocation", async () => {
  const context = createTestDatabase();
  databases.push(context);
  const issuedAt = new Date("2026-11-28T04:00:00.000Z");
  const numbers = await Promise.all(
    Array.from({ length: 25 }, () => allocateInvoiceNo(context.database, issuedAt)),
  );

  assert.equal(new Set(numbers).size, 25);
  assert.deepEqual(
    numbers.sort(),
    Array.from({ length: 25 }, (_, index) => `INV-2026-${String(index + 1).padStart(6, "0")}`),
  );
});

test("invoice numbering uses the Malaysia calendar year", async () => {
  const context = createTestDatabase();
  databases.push(context);
  // 16:30 UTC on Dec 31 is already 00:30 on Jan 1 in Malaysia.
  const issuedAt = new Date("2026-12-31T16:30:00.000Z");

  assert.equal(await allocateInvoiceNo(context.database, issuedAt), "INV-2027-000001");
});
