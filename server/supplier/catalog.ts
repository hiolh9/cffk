import { and, asc, eq, like, inArray } from "drizzle-orm";
import { appError } from "@/lib/app-error";
import {
  productSku,
  productV2,
  supplierAccount,
  supplierBinding,
  supplierSyncSettings,
} from "@/database/drizzle/schema";
import { createSupplierAdapterFromAccount } from "./providers/factory";
import type { SupplierProvider } from "./schema";
import type { SupplierProduct } from "./providers/types";
import type { requireAdmin } from "@/server/telefunc-context";
import { serializeBuyerForm } from "@/lib/buyer-form";
import {
  mergeMooGoldProductBuyerFields,
  mergeMooGoldSkuBuyerFormJson,
} from "./buyer-fields";

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;

export type SupplierDb = ReturnType<typeof requireAdmin>["db"];

async function ensureSyncSettings(
  db: SupplierDb,
  patch: {
    lastStartedAt?: Date;
    lastCompletedAt?: Date | null;
    lastStatus?: "idle" | "running" | "success" | "failed";
    lastError?: string | null;
  },
) {
  const [existing] = await db
    .select({ id: supplierSyncSettings.id })
    .from(supplierSyncSettings)
    .where(eq(supplierSyncSettings.id, 1))
    .limit(1);
  if (existing) {
    await db
      .update(supplierSyncSettings)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(supplierSyncSettings.id, 1));
  } else {
    const now = new Date();
    await db.insert(supplierSyncSettings).values({
      id: 1,
      enabled: true,
      intervalMs: 3_600_000,
      lastStartedAt: patch.lastStartedAt,
      lastCompletedAt: patch.lastCompletedAt ?? null,
      lastStatus: patch.lastStatus ?? "idle",
      lastError: patch.lastError ?? null,
      createdAt: now,
      updatedAt: now,
    });
  }
}

/** Call only from a telefunc after requireAdmin / requireAdminSecure — pass `db`, never call getContext here. */
export async function listSupplierSources(db: SupplierDb) {
  const accounts = await db
    .select({
      provider: supplierAccount.provider,
      normalizedApiOrigin: supplierAccount.normalizedApiOrigin,
      protocolVersion: supplierAccount.protocolVersion,
      name: supplierAccount.name,
      currency: supplierAccount.currency,
      currencyDecimals: supplierAccount.currencyDecimals,
    })
    .from(supplierAccount)
    .where(eq(supplierAccount.enabled, true))
    .orderBy(asc(supplierAccount.name));
  const seen = new Set<string>();
  return accounts.filter((a) => {
    const key = `${a.provider}|${a.normalizedApiOrigin}|${a.protocolVersion}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function fetchSupplierCatalog(
  db: SupplierDb,
  source: { provider: SupplierProvider; normalizedApiOrigin: string; protocolVersion: string },
  search = "",
  page = 1,
  pageSize = DEFAULT_PAGE_SIZE,
  forceRefresh = false,
  fixieUrl?: string,
  runtime?: { fetcher?: typeof fetch; relayUrl?: string; relaySecret?: string },
) {
  const size = Math.min(MAX_PAGE_SIZE, Math.max(1, pageSize));
  const safePage = Math.max(1, page);
  const [account] = await db
    .select()
    .from(supplierAccount)
    .where(
      and(
        eq(supplierAccount.provider, source.provider),
        eq(supplierAccount.normalizedApiOrigin, source.normalizedApiOrigin),
        eq(supplierAccount.enabled, true),
      ),
    )
    .orderBy(asc(supplierAccount.id))
    .limit(1);
  if (!account) appError("SUPPLIER_ACCOUNT_NOT_FOUND");

  const adapter = await createSupplierAdapterFromAccount(account, { fixieUrl });
  const q = search.trim().toLowerCase();

  // When searching, pull a larger window so matches across items aren't missed on page 1 alone.
  const queryPageSize = q ? Math.max(size, MAX_PAGE_SIZE) : size;
  const queryPage = q ? 1 : safePage;

  const listed = await adapter.listProducts({
    page: queryPage,
    pageSize: queryPageSize,
    forceRefresh,
    includeInactive: true,
  });

  let products: SupplierProduct[] = Array.isArray(listed?.products)
    ? listed.products
    : Array.isArray(listed)
      ? (listed as unknown as SupplierProduct[])
      : [];
  let total = typeof listed?.total === "number" ? listed.total : products.length;
  const warnings = Array.isArray(listed?.warnings) ? listed.warnings : [];

  if (q) {
    products = products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.skus.some((s) => s.name.toLowerCase().includes(q) || s.id.toLowerCase().includes(q)),
    );
    total = products.length;
    const start = (safePage - 1) * size;
    products = products.slice(start, start + size);
  }

  const upstreamIds = products.map((p) => p.id);
  const localNameBySku = new Map<string, string>();
  if (upstreamIds.length) {
    const bindings = await db
      .select({
        upstreamProductId: supplierBinding.upstreamProductId,
        upstreamSkuId: supplierBinding.upstreamSkuId,
        productName: productV2.name,
      })
      .from(supplierBinding)
      .innerJoin(productSku, eq(productSku.id, supplierBinding.productSkuId))
      .innerJoin(productV2, eq(productV2.id, productSku.productId))
      .where(
        and(
          eq(supplierBinding.provider, source.provider),
          eq(supplierBinding.normalizedApiOrigin, source.normalizedApiOrigin),
          eq(supplierBinding.protocolVersion, source.protocolVersion),
          eq(supplierBinding.enabled, true),
          inArray(supplierBinding.upstreamProductId, upstreamIds),
        ),
      );
    for (const b of bindings) {
      localNameBySku.set(`${b.upstreamProductId}:${b.upstreamSkuId}`, b.productName);
    }
  }

  const enriched = products.map((p) => ({
    ...p,
    skus: p.skus.map((sku) => ({
      ...sku,
      localProductName: localNameBySku.get(`${p.id}:${sku.id}`) ?? null,
    })),
  }));

  return { products: enriched, total, page: safePage, pageSize: size, warnings };
}

export async function getSupplierSourceBindingCount(
  db: SupplierDb,
  source: { provider: SupplierProvider; normalizedApiOrigin: string; protocolVersion: string },
) {
  const rows = await db
    .select({ id: supplierBinding.id })
    .from(supplierBinding)
    .where(
      and(
        eq(supplierBinding.provider, source.provider),
        eq(supplierBinding.normalizedApiOrigin, source.normalizedApiOrigin),
        eq(supplierBinding.protocolVersion, source.protocolVersion),
        eq(supplierBinding.enabled, true),
      ),
    );
  return { bindingCount: rows.length, count: rows.length };
}

function getMooGoldCategoryIdHint(purchaseContextJson: string | null | undefined): number | undefined {
  if (!purchaseContextJson?.trim()) return undefined;
  try {
    const context = JSON.parse(purchaseContextJson) as {
      code?: unknown;
      widget?: { category?: unknown };
    };
    for (const raw of [context.code, context.widget?.category]) {
      const value = typeof raw === "string" || typeof raw === "number" ? Number(raw) : NaN;
      if (Number.isSafeInteger(value) && value > 0) return value;
    }
  } catch {
    // Legacy bindings may not contain valid purchase context JSON.
  }
  return undefined;
}

export async function syncSupplierSource(
  db: SupplierDb,
  source: { provider: SupplierProvider; normalizedApiOrigin: string; protocolVersion: string },
  fixieUrl?: string,
) {
  await ensureSyncSettings(db, { lastStartedAt: new Date(), lastStatus: "running", lastError: null });
  try {
    const [account] = await db
      .select()
      .from(supplierAccount)
      .where(
        and(
          eq(supplierAccount.provider, source.provider),
          eq(supplierAccount.normalizedApiOrigin, source.normalizedApiOrigin),
          eq(supplierAccount.enabled, true),
        ),
      )
      .limit(1);
    if (!account) appError("SUPPLIER_ACCOUNT_NOT_FOUND");

    const bindings = await db
      .select({
        id: supplierBinding.id,
        productSkuId: supplierBinding.productSkuId,
        upstreamProductId: supplierBinding.upstreamProductId,
        upstreamSkuId: supplierBinding.upstreamSkuId,
        purchaseContextJson: supplierBinding.purchaseContextJson,
        productId: productSku.productId,
        skuBuyerFormJson: productSku.buyerFormJson,
        productBuyerFormJson: productV2.buyerFormJson,
      })
      .from(supplierBinding)
      .innerJoin(productSku, eq(productSku.id, supplierBinding.productSkuId))
      .innerJoin(productV2, eq(productV2.id, productSku.productId))
      .where(
        and(
          eq(supplierBinding.provider, source.provider),
          eq(supplierBinding.normalizedApiOrigin, source.normalizedApiOrigin),
          eq(supplierBinding.protocolVersion, source.protocolVersion),
          eq(supplierBinding.enabled, true),
        ),
      )
      .limit(500);

    const adapter = await createSupplierAdapterFromAccount(account, {
      fixieUrl,
      fetcher: runtime?.fetcher,
      relayUrl: runtime?.relayUrl,
      relaySecret: runtime?.relaySecret,
    });
    let updated = 0;
    let buyerProductsChecked = 0;
    let buyerFormsUpdated = 0;
    let buyerFieldSyncFailures = 0;
    const now = new Date();

    const bindingsByProduct = new Map<string, typeof bindings>();
    for (const binding of bindings) {
      const categoryIdHint = source.provider === "moogold"
        ? getMooGoldCategoryIdHint(binding.purchaseContextJson)
        : undefined;
      const groupKey = source.provider === "moogold"
        ? `${binding.upstreamProductId}:${categoryIdHint ?? "unknown"}`
        : binding.upstreamProductId;
      const current = bindingsByProduct.get(groupKey) ?? [];
      current.push(binding);
      bindingsByProduct.set(groupKey, current);
    }

    for (const productBindings of bindingsByProduct.values()) {
      const upstreamProductId = productBindings[0]!.upstreamProductId;
      let upstreamProduct: SupplierProduct | null = null;
      let buyerFieldError = false;

      // MooGold buyer fields live in Product Details (sometimes inside each
      // Variation). Fetch those details once per upstream product, bypassing
      // the adapter cache so an explicit sync always sees fresh metadata.
      if (source.provider === "moogold") {
        const categoryIdHint = productBindings
          .map((binding) => getMooGoldCategoryIdHint(binding.purchaseContextJson))
          .find((value): value is number => value !== undefined);
        if (adapter.getProduct && categoryIdHint !== undefined) {
          try {
            upstreamProduct = await adapter.getProduct(upstreamProductId, categoryIdHint, {
              forceRefresh: true,
            });
            buyerProductsChecked += 1;
          } catch {
            buyerFieldError = true;
            buyerFieldSyncFailures += productBindings.length;
          }
        } else {
          buyerFieldError = true;
          buyerFieldSyncFailures += productBindings.length;
        }
      }

      // Keep cost/stock synchronization working even if Product Details is
      // unavailable. If details were loaded, use those exact variation rows
      // so a sibling category/variation cannot accidentally be matched.
      for (const binding of productBindings) {
        try {
          const detailedSku = upstreamProduct?.skus.find((sku) => sku.id === binding.upstreamSkuId);
          const sku = upstreamProduct
            ? detailedSku
            : await adapter.getSku(binding.upstreamProductId, binding.upstreamSkuId);
          if (!sku) throw new Error("supplier_sku_not_found");

          await db
            .update(supplierBinding)
            .set({
              referenceCostMinor: sku.costMinor,
              stockQuantity: sku.stockQuantity,
              remoteStatus: sku.active ? "active" : "inactive",
              lastSyncedAt: now,
              lastErrorCode: buyerFieldError ? "sync_buyer_fields_failed" : null,
              updatedAt: now,
            })
            .where(eq(supplierBinding.id, binding.id));
          updated += 1;
        } catch {
          await db
            .update(supplierBinding)
            .set({ lastErrorCode: "sync_sku_failed", updatedAt: now })
            .where(eq(supplierBinding.id, binding.id));
          if (upstreamProduct && !upstreamProduct.skus.some((sku) => sku.id === binding.upstreamSkuId)) {
            buyerFieldSyncFailures += 1;
          }
        }
      }

      if (source.provider !== "moogold" || !upstreamProduct) continue;

      // A supplier product can have multiple local product records. Merge the
      // upstream shared fields into each local product independently so that
      // its merchant-authored fields remain local to that product.
      const bindingsByLocalProduct = new Map<number, typeof productBindings>();
      for (const binding of productBindings) {
        const current = bindingsByLocalProduct.get(binding.productId) ?? [];
        current.push(binding);
        bindingsByLocalProduct.set(binding.productId, current);
      }

      for (const [localProductId, localBindings] of bindingsByLocalProduct) {
        const firstBinding = localBindings[0]!;
        const productFields = mergeMooGoldProductBuyerFields(
          firstBinding.productBuyerFormJson,
          upstreamProduct.buyerFields ?? [],
        );
        const productBuyerFormJson = serializeBuyerForm(productFields) || null;
        const currentProductFormJson = firstBinding.productBuyerFormJson?.trim()
          ? firstBinding.productBuyerFormJson
          : null;

        if (productBuyerFormJson !== currentProductFormJson) {
          await db
            .update(productV2)
            .set({ buyerFormJson: productBuyerFormJson, updatedAt: now })
            .where(eq(productV2.id, localProductId));
          buyerFormsUpdated += 1;
        }

        for (const binding of localBindings) {
          const variation = upstreamProduct.skus.find((sku) => sku.id === binding.upstreamSkuId);
          if (!variation) continue;

          const nextSkuFormJson = mergeMooGoldSkuBuyerFormJson(
            productFields,
            binding.skuBuyerFormJson,
            variation.buyerFields ?? [],
          );
          const currentSkuFormJson = binding.skuBuyerFormJson?.trim()
            ? binding.skuBuyerFormJson
            : null;

          if (nextSkuFormJson !== currentSkuFormJson) {
            await db
              .update(productSku)
              .set({ buyerFormJson: nextSkuFormJson, updatedAt: now })
              .where(eq(productSku.id, binding.productSkuId));
            buyerFormsUpdated += 1;
          }
        }
      }
    }

    await ensureSyncSettings(db, { lastCompletedAt: new Date(), lastStatus: "success", lastError: null });
    return {
      ok: true,
      updated,
      bindingCount: bindings.length,
      buyerProductsChecked,
      buyerFormsUpdated,
      buyerFieldSyncFailures,
    };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "sync_failed";
    await ensureSyncSettings(db, { lastCompletedAt: new Date(), lastStatus: "failed", lastError: message });
    throw cause;
  }
}

export async function loadSupplierBindings(
  db: SupplierDb,
  input: { provider?: SupplierProvider; normalizedApiOrigin?: string; search?: string } = {},
) {
  const conditions = [];
  if (input.provider) conditions.push(eq(supplierBinding.provider, input.provider));
  if (input.normalizedApiOrigin) conditions.push(eq(supplierBinding.normalizedApiOrigin, input.normalizedApiOrigin));
  if (input.search?.trim()) conditions.push(like(supplierBinding.upstreamSkuName, `%${input.search.trim()}%`));
  const where = conditions.length ? and(...conditions) : undefined;
  return db.select().from(supplierBinding).where(where).orderBy(asc(supplierBinding.id)).limit(200);
}

export async function loadSupplierBindingTargets(db: SupplierDb) {
  return db
    .select({ id: productSku.id, productId: productSku.productId, productName: productV2.name })
    .from(productSku)
    .innerJoin(productV2, eq(productV2.id, productSku.productId))
    .orderBy(asc(productV2.name))
    .limit(500);
}
