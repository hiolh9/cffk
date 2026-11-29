import { and, eq, inArray } from "drizzle-orm";
import { appError } from "@/lib/app-error";
import { slugify } from "@/lib/slugify";
import { supplierPurchaseContextSchema } from "./schema";
import { category, productSku, productV2, supplierAccount, supplierBinding } from "@/database/drizzle/schema";
import type { requireAdmin } from "@/server/telefunc-context";
import type { SupplierProduct } from "./providers/types";
import type { SupplierProvider } from "./schema";
import { assertSupplierSkuPublishable } from "./eligibility";
import {
  parseBuyerFormJson,
  serializeBuyerForm,
  type BuyerFormField,
} from "@/lib/buyer-form";

export type SupplierDb = ReturnType<typeof requireAdmin>["db"];

export type SupplierImportInput = {
  provider: SupplierProvider;
  normalizedApiOrigin: string;
  protocolVersion: string;
  productId: string;
  skuIds: string[];
  fixedMarkupMinor: string;
  markupBps: number;
  publish: boolean;
};

function markupMinor(costMinor: string, fixedMarkupMinor: string, markupBps: number) {
  const cost = BigInt(costMinor);
  const fixed = BigInt(fixedMarkupMinor);
  return ((cost * BigInt(10_000 + markupBps)) / 10_000n + fixed).toString();
}

function uniqueSlug(base: string, suffix: string) {
  const value = slugify(base) || "supplier-product";
  return `${value}-${slugify(suffix) || "item"}`.slice(0, 180);
}

/** Merge forms by upstream parameter name; later groups override earlier ones. */
function mergeSupplierBuyerFields(...groups: BuyerFormField[][]): BuyerFormField[] {
  const result: BuyerFormField[] = [];
  const indexByKey = new Map<string, number>();

  for (const group of groups) {
    for (const field of group) {
      const signature = (field.supplierKey?.trim() || field.key).toLowerCase();
      const existingIndex = indexByKey.get(signature);
      if (existingIndex === undefined) {
        indexByKey.set(signature, result.length);
        result.push(field);
      } else {
        result[existingIndex] = { ...result[existingIndex]!, ...field };
      }
    }
  }

  return result;
}

export async function importSupplierProduct(
  db: SupplierDb,
  input: SupplierImportInput,
  catalogProduct: SupplierProduct,
) {
  if (catalogProduct.id !== input.productId) appError("SUPPLIER_PRODUCT_NOT_FOUND");
  const selected = catalogProduct.skus.filter((sku) => input.skuIds.includes(sku.id));
  if (!selected.length) appError("SUPPLIER_SKU_REQUIRED");
  if (new Set(selected.map((sku) => sku.name)).size !== selected.length) appError("PRODUCT_SKU_NAME_CONFLICT");
  if (!/^(0|[1-9]\d*)$/.test(input.fixedMarkupMinor) || input.markupBps < 0 || input.markupBps > 1_000_000)
    appError("SUPPLIER_MARKUP_INVALID");
  const preparedSelected = selected.map((sku, sort) => {
    const priceMinor = BigInt(markupMinor(sku.costMinor, input.fixedMarkupMinor, input.markupBps));
    if (priceMinor < 1n || priceMinor > BigInt(Number.MAX_SAFE_INTEGER)) appError("SUPPLIER_MARKUP_INVALID");
    const purchaseContext = sku.purchaseContext ? supplierPurchaseContextSchema.parse(sku.purchaseContext) : undefined;
    return { sku, sort, price: Number(priceMinor), priceMinor: priceMinor.toString(), purchaseContextJson: purchaseContext ? JSON.stringify(purchaseContext) : null };
  });

  const [account] = await db
    .select({ currency: supplierAccount.currency })
    .from(supplierAccount)
    .where(
      and(
        eq(supplierAccount.provider, input.provider),
        eq(supplierAccount.normalizedApiOrigin, input.normalizedApiOrigin),
        eq(supplierAccount.protocolVersion, input.protocolVersion),
        eq(supplierAccount.enabled, true),
      ),
    )
    .limit(1);
  if (!account) appError("SUPPLIER_SOURCE_NO_ACCOUNT");

  const now = new Date();
  const targetSlug = uniqueSlug(catalogProduct.name, `${input.provider}-${input.productId}`);

  const [existing] = await db
    .select({ productId: productV2.id })
    .from(supplierBinding)
    .innerJoin(productSku, eq(productSku.id, supplierBinding.productSkuId))
    .innerJoin(productV2, eq(productV2.id, productSku.productId))
    .where(
      and(
        eq(supplierBinding.provider, input.provider),
        eq(supplierBinding.normalizedApiOrigin, input.normalizedApiOrigin),
        eq(supplierBinding.protocolVersion, input.protocolVersion),
        eq(supplierBinding.upstreamProductId, input.productId),
      ),
    )
    .limit(1);

  let localProduct: typeof productV2.$inferSelect | undefined;
  if (existing) {
    localProduct = (await db.select().from(productV2).where(eq(productV2.id, existing.productId)).limit(1))[0];
  }

  if (!localProduct) {
    localProduct = (await db.select().from(productV2).where(eq(productV2.slug, targetSlug)).limit(1))[0];
  }

  if (!localProduct) {
    const [defaultCategory] = await db
      .select({ id: category.id })
      .from(category)
      .where(and(eq(category.slug, "default"), eq(category.status, "ACTIVE")))
      .limit(1);
    if (!defaultCategory) appError("PRODUCT_CATEGORY_REQUIRED");

    const [created] = await db
      .insert(productV2)
      .values({
        categoryId: defaultCategory.id,
        name: catalogProduct.name,
        slug: targetSlug,
        description: catalogProduct.description || catalogProduct.name,
        status: "DRAFT",
        taxCategory: "Digital_Goods",
        sort: 0,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    localProduct = created;
  }
  if (!localProduct) appError("SUPPLIER_IMPORT_FAILED");

  // Persist the fields detected by the provider (including Server List options).
  // Keep any merchant-edited form intact on subsequent imports.
    /**
   * Synchronize MooGold supplier-generated buyer fields.
   *
   * Rules:
   * 1. Refresh fields generated by the supplier adapter.
   * 2. Preserve manually configured buyer fields.
   * 3. Support legacy fields generated by the old importer,
   *    which did not have the autoGenerated marker.
   * 4. Remove obsolete supplier-generated fields when they no
   *    longer appear in the upstream response.
   */
  let productBuyerFieldsForSku: BuyerFormField[] = [];
  if (input.provider === "moogold") {
    const isMoogoldDirectTopup = selected.some((sku) =>
      String(
        sku.purchaseContext?.code ??
        sku.purchaseContext?.widget?.category ??
        "",
      ) === "50",
    );

    const existingFields = parseBuyerFormJson(
      localProduct.buyerFormJson,
    ).fields;

    // Keep merchant-created fields.
    // Remove old supplier-generated fields before refreshing them.
    const preservedManualFields = existingFields.filter((field) => {
      if (field.autoGenerated) return false;

      // Compatibility with fields created by the previous importer,
      // which did not store an autoGenerated marker.
      const supplierKey = field.supplierKey?.trim().toLowerCase();

      const legacyUserId =
        field.key === "user_id" &&
        supplierKey === "user id";

      const legacyServer =
        field.key === "server" &&
        supplierKey === "server";

      return !legacyUserId && !legacyServer;
    });

    // Use provider-detected fields when available.
    // Keep User ID as a fallback for direct top-up products.
    const hasVariationFields = selected.some((sku) => Boolean(sku.buyerFields?.length));
    const fallbackFields = isMoogoldDirectTopup && !hasVariationFields
      ? [
          {
            key: "user_id",
            label: "User ID",
            type: "text" as const,
            required: true,
            placeholder: "Enter the account / player User ID",
            supplierKey: "User ID",
            passToSupplier: true,
            autoGenerated: true,
          },
        ]
      : [];

    const detectedFields =
      catalogProduct.buyerFields?.length
        ? catalogProduct.buyerFields
        : fallbackFields;

    const refreshedSupplierFields = detectedFields.map((field) => ({
      ...field,
      autoGenerated: true,
    }));

    const mergedFields = mergeSupplierBuyerFields(preservedManualFields, refreshedSupplierFields);
    productBuyerFieldsForSku = mergedFields;

    const buyerFormJson =
      serializeBuyerForm(mergedFields) || null;

    const currentBuyerFormJson =
      localProduct.buyerFormJson?.trim()
        ? localProduct.buyerFormJson
        : null;

    if (buyerFormJson !== currentBuyerFormJson) {
      await db
        .update(productV2)
        .set({
          buyerFormJson,
          updatedAt: now,
        })
        .where(eq(productV2.id, localProduct.id));
    }
  }

  const productBindings = await db
    .select({
      id: supplierBinding.id,
      upstreamSkuId: supplierBinding.upstreamSkuId,
      productSkuId: supplierBinding.productSkuId,
      enabled: supplierBinding.enabled,
      buyerFormJson: productSku.buyerFormJson,
    })
    .from(supplierBinding)
    .innerJoin(productSku, eq(productSku.id, supplierBinding.productSkuId))
    .where(
      and(
        eq(supplierBinding.provider, input.provider),
        eq(supplierBinding.normalizedApiOrigin, input.normalizedApiOrigin),
        eq(supplierBinding.protocolVersion, input.protocolVersion),
        eq(supplierBinding.upstreamProductId, input.productId),
      ),
    );

  const selectedSkuIds = new Set(selected.map((sku) => sku.id));
  const existingBindingBySku = new Map<string, typeof productBindings[number]>();
  for (const binding of productBindings) {
    const previous = existingBindingBySku.get(binding.upstreamSkuId);
    if (
      !previous ||
      (binding.enabled && !previous.enabled) ||
      (binding.enabled === previous.enabled && binding.id > previous.id)
    ) {
      existingBindingBySku.set(binding.upstreamSkuId, binding);
    }
  }

  // The storefront prefers SKU-level forms. Persist the shared product
  // fields together with each selected variation's own detected fields so
  // two variations never accidentally share one another's account parameters.
  const skuBuyerFormJsonById = new Map<string, string | null>();
  if (input.provider === "moogold") {
    for (const item of preparedSelected) {
      const existingBinding = existingBindingBySku.get(item.sku.id);
      const existingSkuFields = parseBuyerFormJson(existingBinding?.buyerFormJson).fields;
      const preservedManualSkuFields = existingSkuFields.filter((field) => {
        if (field.autoGenerated) return false;
        const supplierKey = field.supplierKey?.trim().toLowerCase();
        return !(
          field.key === "user_id" && supplierKey === "user id"
        ) && !(
          field.key === "server" && supplierKey === "server"
        );
      });
      const mergedSkuFields = mergeSupplierBuyerFields(
        productBuyerFieldsForSku,
        preservedManualSkuFields,
        item.sku.buyerFields ?? [],
      );
      skuBuyerFormJsonById.set(item.sku.id, serializeBuyerForm(mergedSkuFields) || null);
    }
  }

  const staleBindings = productBindings.filter(
    (binding) => binding.enabled && !selectedSkuIds.has(binding.upstreamSkuId),
  );
  const writeStatements: Array<Parameters<typeof db.batch>[0][number]> = [];

  const STALE_BINDING_CHUNK_SIZE = 90;
  for (let offset = 0; offset < staleBindings.length; offset += STALE_BINDING_CHUNK_SIZE) {
    const chunk = staleBindings.slice(offset, offset + STALE_BINDING_CHUNK_SIZE);
    const staleBindingIds = chunk.map((binding) => binding.id);
    const staleProductSkuIds = chunk.map((binding) => binding.productSkuId);
    writeStatements.push(
      db
        .update(supplierBinding)
        .set({ enabled: false, updatedAt: now })
        .where(inArray(supplierBinding.id, staleBindingIds)),
      db
        .update(productSku)
        .set({ status: "INACTIVE", updatedAt: now })
        .where(inArray(productSku.id, staleProductSkuIds)),
    );
  }

  const existingSelected = preparedSelected.filter((item) => existingBindingBySku.has(item.sku.id));
  const newSelected = preparedSelected.filter((item) => !existingBindingBySku.has(item.sku.id));

  for (const item of existingSelected) {
    const binding = existingBindingBySku.get(item.sku.id)!;
    writeStatements.push(
      db
        .update(productSku)
        .set({
          name: item.sku.name,
          price: item.price,
          status: "INACTIVE",
          ...(input.provider === "moogold" ? { buyerFormJson: skuBuyerFormJsonById.get(item.sku.id) ?? null } : {}),
          updatedAt: now,
        })
        .where(eq(productSku.id, binding.productSkuId)),
      db
        .update(supplierBinding)
        .set({
          upstreamProductName: catalogProduct.name,
          upstreamSkuName: item.sku.name,
          purchaseContextJson: item.purchaseContextJson,
          referenceCostMinor: item.sku.costMinor,
          maxCostMinor: item.priceMinor,
          stockQuantity: item.sku.stockQuantity,
          remoteStatus: catalogProduct.active && item.sku.active ? "active" : "inactive",
          lastSyncedAt: now,
          lastErrorCode: null,
          enabled: true,
          updatedAt: now,
        })
        .where(eq(supplierBinding.id, binding.id)),
    );
  }

  const coverImage = catalogProduct.imageUrls[0] ?? null;
  if (!localProduct.coverImage && coverImage) {
    writeStatements.push(
      db
        .update(productV2)
        .set({ coverImage, updatedAt: now })
        .where(eq(productV2.id, localProduct.id)),
    );
  }

  // Keep batches bounded for D1 while collapsing per-SKU updates into a few round trips.
  const WRITE_BATCH_SIZE = 80;
  for (let offset = 0; offset < writeStatements.length; offset += WRITE_BATCH_SIZE) {
    const chunk = writeStatements.slice(offset, offset + WRITE_BATCH_SIZE);
    await db.batch(chunk as Parameters<typeof db.batch>[0]);
  }

  // New SKUs are inserted in bulk, then their supplier bindings are inserted
  // in one statement per chunk instead of two database round trips per SKU.
  // supplierBinding has 17 inserted columns; keep each multi-row statement
  // below D1's 100-bound-parameter limit (5 rows = 85 parameters).
  const INSERT_CHUNK_SIZE = 5;
  let imported = existingSelected.length;
  for (let offset = 0; offset < newSelected.length; offset += INSERT_CHUNK_SIZE) {
    const chunk = newSelected.slice(offset, offset + INSERT_CHUNK_SIZE);
    const createdSkus = await db
      .insert(productSku)
      .values(
        chunk.map((item) => ({
          productId: localProduct.id,
          name: item.sku.name,
          price: item.price,
          status: "INACTIVE" as const,
          ...(input.provider === "moogold" ? { buyerFormJson: skuBuyerFormJsonById.get(item.sku.id) ?? null } : {}),
          fulfillmentSource: "SUPPLIER" as const,
          deliveryType: "SUPPLIER" as const,
          physicalStock: null,
          minBuy: 1,
          maxBuy: 1,
          sort: item.sort,
          createdAt: now,
          updatedAt: now,
        })),
      )
      .returning({ id: productSku.id, name: productSku.name });

    const createdIdByName = new Map(createdSkus.map((sku) => [sku.name, sku.id]));
    const bindingValues = chunk.map((item) => {
      const productSkuId = createdIdByName.get(item.sku.name);
      if (!productSkuId) appError("SUPPLIER_IMPORT_FAILED");
      return {
        productSkuId,
        provider: input.provider,
        normalizedApiOrigin: input.normalizedApiOrigin,
        protocolVersion: input.protocolVersion,
        upstreamProductId: input.productId,
        upstreamSkuId: item.sku.id,
        upstreamProductName: catalogProduct.name,
        upstreamSkuName: item.sku.name,
        purchaseContextJson: item.purchaseContextJson,
        referenceCostMinor: item.sku.costMinor,
        maxCostMinor: item.priceMinor,
        stockQuantity: item.sku.stockQuantity,
        remoteStatus: catalogProduct.active && item.sku.active ? "active" as const : "inactive" as const,
        lastSyncedAt: now,
        enabled: true,
        createdAt: now,
        updatedAt: now,
      };
    });
    await db.insert(supplierBinding).values(bindingValues);
    imported += chunk.length;
  }

  if (input.publish) {
    if (!catalogProduct.active || selected.some((sku) => !sku.active)) appError("SUPPLIER_SKU_UNAVAILABLE");
    const selectedBindings = await db
      .select({ productSkuId: supplierBinding.productSkuId })
      .from(supplierBinding)
      .where(
        and(
          eq(supplierBinding.provider, input.provider),
          eq(supplierBinding.normalizedApiOrigin, input.normalizedApiOrigin),
          eq(supplierBinding.protocolVersion, input.protocolVersion),
          eq(supplierBinding.upstreamProductId, input.productId),
          inArray(
            supplierBinding.upstreamSkuId,
            selected.map((sku) => sku.id),
          ),
          eq(supplierBinding.enabled, true),
        ),
      );
    const selectedLocalSkuIds = selectedBindings.map((binding) => binding.productSkuId);
    if (!selectedLocalSkuIds.length) appError("SUPPLIER_IMPORT_FAILED");
    for (const productSkuId of selectedLocalSkuIds) await assertSupplierSkuPublishable(db, productSkuId);
    await db
      .update(productSku)
      .set({ status: "ACTIVE", updatedAt: now })
      .where(and(inArray(productSku.id, selectedLocalSkuIds), eq(productSku.fulfillmentSource, "SUPPLIER")));
    await db
      .update(productV2)
      .set({ status: "ACTIVE", updatedAt: now })
      .where(eq(productV2.id, localProduct.id));
  }
  return { productId: localProduct.id, imported, currency: account.currency };
}

export type SupplierBindingSwitchInput = {
  productSkuId: number;
  provider: SupplierProvider;
  normalizedApiOrigin: string;
  protocolVersion: string;
  productId: string;
  skuId: string;
};

export async function switchSupplierBinding(
  db: SupplierDb,
  input: SupplierBindingSwitchInput,
  catalogProduct: SupplierProduct,
) {
  const sku = catalogProduct.skus.find((item) => item.id === input.skuId);
  if (catalogProduct.id !== input.productId || !sku) appError("SUPPLIER_SKU_NOT_FOUND");
  const [target] = await db.select().from(productSku).where(eq(productSku.id, input.productSkuId)).limit(1);
  if (!target) appError("PRODUCT_SKU_NOT_FOUND");
  if (target.fulfillmentSource !== "SUPPLIER" || target.deliveryType !== "SUPPLIER")
    appError("SUPPLIER_FULFILLMENT_INVALID");
  const [account] = await db
    .select({ currency: supplierAccount.currency })
    .from(supplierAccount)
    .where(
      and(
        eq(supplierAccount.provider, input.provider),
        eq(supplierAccount.normalizedApiOrigin, input.normalizedApiOrigin),
        eq(supplierAccount.protocolVersion, input.protocolVersion),
        eq(supplierAccount.enabled, true),
      ),
    )
    .limit(1);
  if (!account) appError("SUPPLIER_SOURCE_NO_ACCOUNT");
  const [duplicate] = await db
    .select({ id: supplierBinding.id })
    .from(supplierBinding)
    .where(
      and(
        eq(supplierBinding.provider, input.provider),
        eq(supplierBinding.normalizedApiOrigin, input.normalizedApiOrigin),
        eq(supplierBinding.protocolVersion, input.protocolVersion),
        eq(supplierBinding.upstreamProductId, input.productId),
        eq(supplierBinding.upstreamSkuId, input.skuId),
        eq(supplierBinding.enabled, true),
      ),
    )
    .limit(1);
  if (duplicate) appError("SUPPLIER_BINDING_DUPLICATE");
  const [current] = await db
    .select({ id: supplierBinding.id })
    .from(supplierBinding)
    .where(and(eq(supplierBinding.productSkuId, input.productSkuId), eq(supplierBinding.enabled, true)))
    .limit(1);
  const purchaseContext = sku.purchaseContext ? supplierPurchaseContextSchema.parse(sku.purchaseContext) : undefined;
  const now = new Date();
  if (current)
    await db
      .update(supplierBinding)
      .set({ enabled: false, updatedAt: now })
      .where(eq(supplierBinding.id, current.id));
  const [created] = await db
    .insert(supplierBinding)
    .values({
      productSkuId: target.id,
      provider: input.provider,
      normalizedApiOrigin: input.normalizedApiOrigin,
      protocolVersion: input.protocolVersion,
      upstreamProductId: input.productId,
      upstreamSkuId: input.skuId,
      upstreamProductName: catalogProduct.name,
      upstreamSkuName: sku.name,
      purchaseContextJson: purchaseContext ? JSON.stringify(purchaseContext) : null,
      referenceCostMinor: sku.costMinor,
      maxCostMinor: sku.costMinor,
      stockQuantity: sku.stockQuantity,
      remoteStatus: catalogProduct.active && sku.active ? "active" : "inactive",
      lastSyncedAt: now,
      enabled: true,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: supplierBinding.id });
  if (!created) appError("SUPPLIER_BINDING_SWITCH_FAILED");
  return { id: created.id, productSkuId: target.id, currency: account.currency };
}
