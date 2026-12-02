import { describe, expect, test } from "bun:test";
import { serializeBuyerForm } from "../../lib/buyer-form";
import { assertAdminSupplierValidate } from "../../server/order/admin-validate";
import { MoogoldAdapter } from "../../server/supplier/providers/moogold";
import { createTestDatabase } from "../helpers/sqlite-d1";

function ensureTextColumn(sqlite: ReturnType<typeof createTestDatabase>["sqlite"], table: string, column: string) {
  const columns = sqlite.query(`PRAGMA table_info("${table}")`).all() as { name: string }[];
  if (!columns.some((item) => item.name === column)) {
    sqlite.run(`ALTER TABLE "${table}" ADD COLUMN "${column}" TEXT`);
  }
}

function seedManualOrderSupplierDatabase() {
  const { database, sqlite, close } = createTestDatabase();
  ensureTextColumn(sqlite, "product_v2", "buyerFormJson");
  ensureTextColumn(sqlite, "productSku", "buyerFormJson");

  const now = Date.now();
  const productFields = serializeBuyerForm([
    { key: "legacy_user", label: "Legacy User ID", required: true, supplierKey: "Legacy User ID" },
  ]);
  const skuFields = serializeBuyerForm([
    { key: "player_id", label: "Player ID", required: true, supplierKey: "User ID" },
  ]);

  sqlite.query(
    "INSERT INTO product_v2 (id, categoryId, name, slug, status, sort, createdAt, updatedAt, buyerFormJson) VALUES (1, NULL, 'Test Game', 'test-game', 'ACTIVE', 0, ?, ?, ?)",
  ).run(now, now, productFields);
  sqlite.query(
    "INSERT INTO productSku (id, productId, name, price, status, deliveryType, fulfillmentSource, minBuy, maxBuy, sort, createdAt, updatedAt, buyerFormJson) VALUES (1, 1, '100 Diamonds', 100, 'ACTIVE', 'SUPPLIER', 'SUPPLIER', 1, 10, 0, ?, ?, ?)",
  ).run(now, now, skuFields);
  sqlite.query(
    "INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, currency, currencyDecimals, credentialsJson, enabled, createdAt, updatedAt) VALUES ('account-1', 'moogold', 'https://moogold-validation.example', 'https://moogold-validation.example', 'moogold_v1', 'MooGold test account', 'USD', 2, '{}', 1, ?, ?)",
  ).run(now, now);
  sqlite.query(
    "INSERT INTO supplierBinding (id, productSkuId, provider, normalizedApiOrigin, protocolVersion, upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName, referenceCostMinor, maxCostMinor, remoteStatus, enabled, createdAt, updatedAt) VALUES (1, 1, 'moogold', 'https://moogold-validation.example', 'moogold_v1', 'MOO-PARENT-123', 'MOO-VARIATION-456', 'Test Game', '100 Diamonds', '100', '200', 'active', 1, ?, ?)",
  ).run(now, now);

  return { database, sqlite, close };
}

function makeAdapter(responseBody: unknown, capture?: (payload: Record<string, unknown>) => void) {
  return new MoogoldAdapter({
    baseUrl: "https://moogold-validation.example",
    partnerId: "test-partner",
    secretKey: "test-secret",
    categoryIds: [50],
    currency: "USD",
    currencyDecimals: 2,
    fetcher: async (_input, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      capture?.(payload);
      return new Response(JSON.stringify(responseBody), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
}

describe("admin manual-order MooGold validation", () => {
  test("a supported SKU passes and sends the parent product ID with SKU-specific mapped fields", async () => {
    const { database, close } = seedManualOrderSupplierDatabase();
    let requestPayload: Record<string, unknown> | undefined;
    try {
      const adapter = makeAdapter({
        status: "true",
        message: "Account has been validated.",
        username: "Test Player",
      }, (payload) => { requestPayload = payload; });

      const result = await assertAdminSupplierValidate(
        database,
        1,
        { player_id: "123456" },
        async () => adapter,
      );

      expect(result).toMatchObject({
        skipped: false,
        username: "Test Player",
        message: "Account has been validated.",
      });
      expect(requestPayload).toMatchObject({
        path: "product/validate",
        data: {
          "product-id": "MOO-PARENT-123",
          "User ID": "123456",
        },
      });
    } finally {
      close();
    }
  });

  test("a SKU with automatic validation disabled skips without sending a supplier request", async () => {
    const { database, sqlite, close } = seedManualOrderSupplierDatabase();
    let adapterFactoryCalls = 0;
    try {
      sqlite.query("UPDATE productSku SET supplierValidationEnabled = 0 WHERE id = 1").run();

      await expect(assertAdminSupplierValidate(
        database,
        1,
        { player_id: "123456" },
        async () => {
          adapterFactoryCalls += 1;
          return makeAdapter({ status: "true", message: "Unexpected request" });
        },
      )).resolves.toMatchObject({
        skipped: true,
        reason: "validation_disabled",
      });

      expect(adapterFactoryCalls).toBe(0);
    } finally {
      close();
    }
  });

  test("an unsupported SKU skips validation and allows manual order creation to continue", async () => {
    const { database, close } = seedManualOrderSupplierDatabase();
    try {
      const adapter = makeAdapter({
        status: "false",
        message: "Current SKU does not support validation.",
      });

      await expect(assertAdminSupplierValidate(
        database,
        1,
        { player_id: "123456" },
        async () => adapter,
      )).resolves.toMatchObject({
        skipped: true,
        reason: "unsupported",
        message: "Current SKU does not support validation.",
      });
    } finally {
      close();
    }
  });

  test.each([
    [{ status: "false", message: "Invalid User ID" }, "invalid account"],
    [{ status: "false", message: "Validation failed" }, "API validation failure"],
  ])("%s remains blocked during manual order validation (%s)", async (responseBody) => {
    const { database, close } = seedManualOrderSupplierDatabase();
    try {
      const adapter = makeAdapter(responseBody);
      await expect(assertAdminSupplierValidate(
        database,
        1,
        { player_id: "123456" },
        async () => adapter,
      )).rejects.toMatchObject({ code: "SUPPLIER_VALIDATE_FAILED" });
    } finally {
      close();
    }
  });
});
