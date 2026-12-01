import { telefuncAction } from "@/server/telefunc-action";
import { appError } from "@/lib/app-error";
import { and, asc, eq } from "drizzle-orm";
import { supplierProviderSchema, supplierProtocolVersionSchema, supplierSyncSettingsSchema } from "./schema";
import {
  fetchSupplierCatalog,
  getSupplierSourceBindingCount,
  listSupplierSources,
  loadSupplierBindingTargets,
  loadSupplierBindings,
  syncSupplierSource,
} from "./catalog";
import { switchSupplierBinding } from "./import";
import { requireAdmin, requireAdminSecure } from "@/server/telefunc-context";
import { productSku, productV2, supplierAccount, supplierBinding, supplierSyncSettings } from "@/database/drizzle/schema";
import { createSupplierAdapterFromAccount } from "./providers/factory";
import { MOOGOLD_CATEGORY_IDS } from "./providers/moogold";

/** Read-only catalog views only need basic admin (2FA not required to browse). */
export const onListSupplierSources = telefuncAction(async () => {
  const { db } = requireAdmin();
  return listSupplierSources(db);
});

function parseSupplierSourceInput(input: unknown, withSearch = false) {
  if (!input || typeof input !== "object") appError("SUPPLIER_SOURCE_INPUT_INVALID");
  const value = input as Record<string, unknown>;
  const provider = supplierProviderSchema.safeParse(value.provider);
  const normalizedApiOrigin = typeof value.normalizedApiOrigin === "string" ? value.normalizedApiOrigin.trim() : "";
  const search = typeof value.search === "string" ? value.search : "";
  const page = typeof value.page === "number" && Number.isInteger(value.page) && value.page > 0 ? value.page : 1;
  const forceRefresh = value.forceRefresh === true;
  const protocolVersion = supplierProtocolVersionSchema.safeParse(value.protocolVersion);
  if (
    !provider.success ||
    !protocolVersion.success ||
    !normalizedApiOrigin ||
    (withSearch && typeof value.search !== "undefined" && typeof value.search !== "string")
  ) {
    appError("SUPPLIER_SOURCE_INPUT_INVALID");
  }
  return {
    provider: provider.data,
    normalizedApiOrigin,
    protocolVersion: protocolVersion.data,
    search,
    page,
    forceRefresh,
  };
}

export const onListSupplierProducts = telefuncAction(async (input: unknown) => {
  const { db, context } = requireAdmin();
  const fixieUrl = typeof context.env?.FIXIE_URL === "string" ? context.env.FIXIE_URL : undefined;
  const source = parseSupplierSourceInput(input, true);
  return fetchSupplierCatalog(db, source, source.search, source.page, 20, source.forceRefresh, fixieUrl);
});

export const onListMooGoldCategories = telefuncAction(async (input: unknown) => {
  const { db, context } = requireAdmin();
  const fixieUrl = typeof context.env?.FIXIE_URL === "string" ? context.env.FIXIE_URL : undefined;
  const source = parseSupplierSourceInput(input);
  if (source.provider !== "moogold") appError("SUPPLIER_SOURCE_INPUT_INVALID");

  const [account] = await db
    .select()
    .from(supplierAccount)
    .where(and(
      eq(supplierAccount.provider, source.provider),
      eq(supplierAccount.normalizedApiOrigin, source.normalizedApiOrigin),
      eq(supplierAccount.protocolVersion, source.protocolVersion),
      eq(supplierAccount.enabled, true),
    ))
    .orderBy(asc(supplierAccount.id))
    .limit(1);
  if (!account) appError("SUPPLIER_ACCOUNT_NOT_FOUND");

  const adapter = await createSupplierAdapterFromAccount(account, { fixieUrl });
  if (!adapter.listProductCategories) appError("SUPPLIER_PRODUCT_DIRECTORY_UNAVAILABLE");
  return adapter.listProductCategories();
});

export const onListSupplierProductDirectory = telefuncAction(async (input: unknown) => {
  const { db, context } = requireAdmin();
  const fixieUrl = typeof context.env?.FIXIE_URL === "string" ? context.env.FIXIE_URL : undefined;
  const source = parseSupplierSourceInput(input);
  const value = input as Record<string, unknown>;
  const categoryId =
    typeof value.categoryId === "number" && Number.isSafeInteger(value.categoryId)
      ? value.categoryId
      : 0;
  if (source.provider !== "moogold" || !MOOGOLD_CATEGORY_IDS.includes(categoryId as (typeof MOOGOLD_CATEGORY_IDS)[number]))
    appError("SUPPLIER_SOURCE_INPUT_INVALID");

  const [account] = await db
    .select()
    .from(supplierAccount)
    .where(and(
      eq(supplierAccount.provider, source.provider),
      eq(supplierAccount.normalizedApiOrigin, source.normalizedApiOrigin),
      eq(supplierAccount.protocolVersion, source.protocolVersion),
      eq(supplierAccount.enabled, true),
    ))
    .orderBy(asc(supplierAccount.id))
    .limit(1);
  if (!account) appError("SUPPLIER_ACCOUNT_NOT_FOUND");

  const adapter = await createSupplierAdapterFromAccount(account, { fixieUrl });
  if (!adapter.listProductDirectory) appError("SUPPLIER_PRODUCT_DIRECTORY_UNAVAILABLE");
  return adapter.listProductDirectory({ categoryId, forceRefresh: source.forceRefresh });
});

export const onGetSupplierProductDetail = telefuncAction(async (input: unknown) => {
  const { db, context } = requireAdmin();
  const fixieUrl = typeof context.env?.FIXIE_URL === "string" ? context.env.FIXIE_URL : undefined;
  const source = parseSupplierSourceInput(input);
  const value = input as Record<string, unknown>;
  const productId = typeof value.productId === "string" ? value.productId.trim() : "";
  const categoryId =
    typeof value.categoryId === "number" && Number.isSafeInteger(value.categoryId)
      ? value.categoryId
      : 0;
  if (
    source.provider !== "moogold" ||
    !productId ||
    !MOOGOLD_CATEGORY_IDS.includes(categoryId as (typeof MOOGOLD_CATEGORY_IDS)[number])
  ) appError("SUPPLIER_SOURCE_INPUT_INVALID");

  const [account] = await db
    .select()
    .from(supplierAccount)
    .where(and(
      eq(supplierAccount.provider, source.provider),
      eq(supplierAccount.normalizedApiOrigin, source.normalizedApiOrigin),
      eq(supplierAccount.protocolVersion, source.protocolVersion),
      eq(supplierAccount.enabled, true),
    ))
    .orderBy(asc(supplierAccount.id))
    .limit(1);
  if (!account) appError("SUPPLIER_ACCOUNT_NOT_FOUND");

  const adapter = await createSupplierAdapterFromAccount(account, { fixieUrl });
  if (!adapter.getProduct) appError("SUPPLIER_PRODUCT_DETAIL_UNAVAILABLE");
  const product = await adapter.getProduct(productId, categoryId);

  const bindings = await db
    .select({
      upstreamSkuId: supplierBinding.upstreamSkuId,
      productName: productV2.name,
    })
    .from(supplierBinding)
    .innerJoin(productSku, eq(productSku.id, supplierBinding.productSkuId))
    .innerJoin(productV2, eq(productV2.id, productSku.productId))
    .where(and(
      eq(supplierBinding.provider, source.provider),
      eq(supplierBinding.normalizedApiOrigin, source.normalizedApiOrigin),
      eq(supplierBinding.protocolVersion, source.protocolVersion),
      eq(supplierBinding.upstreamProductId, productId),
      eq(supplierBinding.enabled, true),
    ));
  const localNameBySku = new Map(bindings.map((binding) => [binding.upstreamSkuId, binding.productName]));
  return {
    ...product,
    skus: product.skus.map((sku) => ({
      ...sku,
      localProductName: localNameBySku.get(sku.id) ?? null,
    })),
  };
});

export const onGetSupplierSourceBindingCount = telefuncAction(async (input: unknown) => {
  const { db } = requireAdmin();
  const source = parseSupplierSourceInput(input);
  return getSupplierSourceBindingCount(db, source);
});

export const onSyncSupplierSource = telefuncAction(async (input: unknown) => {
  const { db, context } = await requireAdminSecure();
  const fixieUrl = typeof context.env?.FIXIE_URL === "string" ? context.env.FIXIE_URL : undefined;
  const source = parseSupplierSourceInput(input);
  return syncSupplierSource(db, source, fixieUrl);
});

export const onListSupplierBindingTargets = telefuncAction(async () => {
  const { db } = requireAdmin();
  return loadSupplierBindingTargets(db);
});

export const onListSupplierBindings = telefuncAction(
  async (input: { provider?: string; normalizedApiOrigin?: string; search?: string } = {}) => {
    const { db } = requireAdmin();
    const provider = input.provider === undefined ? undefined : supplierProviderSchema.safeParse(input.provider);
    if (provider && !provider.success) appError("SUPPLIER_SOURCE_INPUT_INVALID");
    if (input.normalizedApiOrigin !== undefined && typeof input.normalizedApiOrigin !== "string")
      appError("SUPPLIER_SOURCE_INPUT_INVALID");
    if (input.search !== undefined && typeof input.search !== "string") appError("SUPPLIER_SOURCE_INPUT_INVALID");
    return loadSupplierBindings(db, {
      provider: provider?.success ? provider.data : undefined,
      normalizedApiOrigin: input.normalizedApiOrigin?.trim(),
      search: input.search?.trim(),
    });
  },
);

export const onSwitchSupplierBinding = telefuncAction(async (input: unknown) => {
  const { db, context } = await requireAdminSecure();
  const fixieUrl = typeof context.env?.FIXIE_URL === "string" ? context.env.FIXIE_URL : undefined;
  if (!input || typeof input !== "object") appError("SUPPLIER_SOURCE_INPUT_INVALID");
  const value = input as Record<string, unknown>;
  const provider = supplierProviderSchema.safeParse(value.provider);
  const normalizedApiOrigin = typeof value.normalizedApiOrigin === "string" ? value.normalizedApiOrigin.trim() : "";
  const protocolVersion = supplierProtocolVersionSchema.safeParse(value.protocolVersion);
  const productSkuId = typeof value.productSkuId === "number" ? value.productSkuId : 0;
  const productId = typeof value.productId === "string" ? value.productId : "";
  const skuId = typeof value.skuId === "string" ? value.skuId : "";
  if (
    !provider.success ||
    !protocolVersion.success ||
    !normalizedApiOrigin ||
    !Number.isInteger(productSkuId) ||
    productSkuId < 1 ||
    !productId ||
    !skuId
  )
    appError("SUPPLIER_SOURCE_INPUT_INVALID");
  const result = await fetchSupplierCatalog(
    db,
    { provider: provider.data, normalizedApiOrigin, protocolVersion: protocolVersion.data },
    "",
    1,
    50,
    false,
    fixieUrl,
  );
  const product = result.products.find((item) => item.id === productId);
  if (!product) appError("SUPPLIER_PRODUCT_NOT_FOUND");
  return switchSupplierBinding(
    db,
    {
      productSkuId,
      provider: provider.data,
      normalizedApiOrigin,
      protocolVersion: protocolVersion.data,
      productId,
      skuId,
    },
    product,
  );
});

export const onGetSupplierSyncSettings = telefuncAction(async () => {
  const { db } = requireAdmin();
  const [row] = await db.select().from(supplierSyncSettings).where(eq(supplierSyncSettings.id, 1)).limit(1);
  return (
    row ?? {
      id: 1,
      enabled: true,
      intervalMs: 3_600_000,
      lastStartedAt: null,
      lastCompletedAt: null,
      lastStatus: "idle" as const,
      lastError: null,
      createdAt: null,
      updatedAt: null,
    }
  );
});

export const onSaveSupplierSyncSettings = telefuncAction(async (input: unknown) => {
  const { db } = await requireAdminSecure();
  const parsed = supplierSyncSettingsSchema.safeParse(input);
  if (!parsed.success) appError("SUPPLIER_SYNC_SETTINGS_INVALID");
  const now = new Date();
  const [existing] = await db
    .select({ id: supplierSyncSettings.id })
    .from(supplierSyncSettings)
    .where(eq(supplierSyncSettings.id, 1))
    .limit(1);
  if (existing)
    await db
      .update(supplierSyncSettings)
      .set({ enabled: parsed.data.enabled, intervalMs: parsed.data.intervalMs, updatedAt: now })
      .where(eq(supplierSyncSettings.id, 1));
  else
    await db.insert(supplierSyncSettings).values({
      id: 1,
      enabled: parsed.data.enabled,
      intervalMs: parsed.data.intervalMs,
      createdAt: now,
      updatedAt: now,
    });
  return parsed.data;
});
