import { telefuncAction } from "@/server/telefunc-action";
import { and, eq } from "drizzle-orm";
import { supplierAccount } from "@/database/drizzle/schema";
import { appError } from "@/lib/app-error";
import { supplierProviderSchema, supplierProtocolVersionSchema } from "./schema";
import { fetchSupplierCatalog } from "./catalog";
import { createSupplierAdapterFromAccount } from "./providers/factory";
import type { SupplierProduct } from "./providers/types";
import { importSupplierProduct, switchSupplierBinding } from "./import";
import { requireAdminSecure } from "@/server/telefunc-context";

function readSourceInput(input: unknown) {
  if (!input || typeof input !== "object") appError("SUPPLIER_IMPORT_INPUT_INVALID");
  const value = input as Record<string, unknown>;
  const provider = supplierProviderSchema.safeParse(value.provider);
  const normalizedApiOrigin = typeof value.normalizedApiOrigin === "string" ? value.normalizedApiOrigin.trim() : "";
  const protocolVersion = supplierProtocolVersionSchema.safeParse(value.protocolVersion);
  if (!provider.success || !protocolVersion.success || !normalizedApiOrigin) appError("SUPPLIER_IMPORT_INPUT_INVALID");
  return { value, provider: provider.data, normalizedApiOrigin, protocolVersion: protocolVersion.data };
}

export const onImportSupplierProduct = telefuncAction(async (input: unknown) => {
  // Capture db once — after await, telefunc getContext() is unavailable on Workers.
  const { db, context } = await requireAdminSecure();
  const fixieUrl = typeof context.env?.FIXIE_URL === "string" ? context.env.FIXIE_URL : undefined;
  const { value, provider, normalizedApiOrigin, protocolVersion } = readSourceInput(input);
  const productId = typeof value.productId === "string" ? value.productId : "";
  const skuIds =
    Array.isArray(value.skuIds) && value.skuIds.every((id) => typeof id === "string") ? value.skuIds : [];
  const fixedMarkupMinor = typeof value.fixedMarkupMinor === "string" ? value.fixedMarkupMinor : "0";
  const markupBps = typeof value.markupBps === "number" ? value.markupBps : 0;
  const publish = value.publish === true;
  const page = typeof value.page === "number" && Number.isInteger(value.page) && value.page > 0 ? value.page : 1;
  const categoryId =
    typeof value.categoryId === "number" && Number.isSafeInteger(value.categoryId) && value.categoryId > 0
      ? value.categoryId
      : undefined;
  if (value.categoryId !== undefined && categoryId === undefined) appError("SUPPLIER_IMPORT_INPUT_INVALID");
  if (!productId || !skuIds.length) appError("SUPPLIER_IMPORT_INPUT_INVALID");

  const [account] = await db
    .select()
    .from(supplierAccount)
    .where(and(
      eq(supplierAccount.provider, provider),
      eq(supplierAccount.normalizedApiOrigin, normalizedApiOrigin),
      eq(supplierAccount.protocolVersion, protocolVersion),
      eq(supplierAccount.enabled, true),
    ))
    .limit(1);
  if (!account) appError("SUPPLIER_SOURCE_NO_ACCOUNT");

  const adapter = await createSupplierAdapterFromAccount(account, { fixieUrl });
  let product: SupplierProduct | undefined;
  if (adapter.getProduct && categoryId !== undefined) {
    // MooGold's product-detail endpoint accepts a single product ID. The
    // category hint comes from the product already displayed in the admin
    // catalog, so importing one product no longer reloads 25 categories and
    // up to 50 unrelated product details.
    product = await adapter.getProduct(productId, categoryId);
  } else {
    // Providers without a targeted product-detail method keep the paged
    // catalog fallback, using the adapter that has already been constructed.
    const result = await adapter.listProducts({ page, pageSize: 50, includeInactive: true });
    product = result.products.find((item) => item.id === productId);
  }
  if (!product) appError("SUPPLIER_PRODUCT_NOT_FOUND");
  return importSupplierProduct(
    db,
    {
      provider,
      normalizedApiOrigin,
      protocolVersion,
      productId,
      skuIds,
      fixedMarkupMinor,
      markupBps,
      publish,
    },
    product,
  );
});

export const onSwitchSupplierBinding = telefuncAction(async (input: unknown) => {
  const { db, context } = await requireAdminSecure();
  const fixieUrl = typeof context.env?.FIXIE_URL === "string" ? context.env.FIXIE_URL : undefined;
  const { value, provider, normalizedApiOrigin, protocolVersion } = readSourceInput(input);
  const productSkuId = typeof value.productSkuId === "number" ? value.productSkuId : 0;
  const productId = typeof value.productId === "string" ? value.productId : "";
  const skuId = typeof value.skuId === "string" ? value.skuId : "";
  if (!Number.isInteger(productSkuId) || productSkuId < 1 || !productId || !skuId)
    appError("SUPPLIER_IMPORT_INPUT_INVALID");
  const result = await fetchSupplierCatalog(
    db,
    { provider, normalizedApiOrigin, protocolVersion },
    "",
    1,
    100,
    false,
    fixieUrl,
  );
  const product = result.products.find((item) => item.id === productId);
  if (!product) appError("SUPPLIER_PRODUCT_NOT_FOUND");
  return switchSupplierBinding(
    db,
    { productSkuId, provider, normalizedApiOrigin, protocolVersion, productId, skuId },
    product,
  );
});
