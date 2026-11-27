import { and, asc, eq, like, or, inArray } from "drizzle-orm";
import { requireAdmin } from "@/server/telefunc-context";
import { appError } from "@/lib/app-error";
import { productSku, productV2, supplierAccount, supplierBinding, supplierSyncSettings } from "@/database/drizzle/schema";
import { createSupplierAdapterFromAccount } from "./providers/factory";
import type { SupplierProvider } from "./schema";
import type { SupplierProduct } from "./providers/types";

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;

async function ensureSyncSettings(
  db: ReturnType<typeof requireAdmin>["db"],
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
    await db.update(supplierSyncSettings).set({ ...patch, updatedAt: new Date() }).where(eq(supplierSyncSettings.id, 1));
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

export async function listSupplierSources() {
  const { db } = requireAdmin();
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
  source: { provider: SupplierProvider; normalizedApiOrigin: string; protocolVersion: string },
  search = "",
  page = 1,
  pageSize = DEFAULT_PAGE_SIZE,
  forceRefresh = false,
) {
  const { db } = requireAdmin();
  const size = Math.min(MAX_PAGE_SIZE, Math.max(1, pageSize));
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

  const adapter = await createSupplierAdapterFromAccount(account);
  const listed = await adapter.listProducts({
    page: Math.max(1, page),
    pageSize: size,
    forceRefresh,
    includeInactive: false,
  });

  // Adapter contract: { products: SupplierProduct[]; total: number }
  let products: SupplierProduct[] = Array.isArray(listed?.products)
    ? listed.products
    : Array.isArray(listed)
      ? (listed as unknown as SupplierProduct[])
      : [];
  let total = typeof listed?.total === "number" ? listed.total : products.length;

  const q = search.trim().toLowerCase();
  if (q) {
    products = products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.skus.some((s) => s.name.toLowerCase().includes(q) || s.id.toLowerCase().includes(q)),
    );
    total = products.length;
  }

  // Attach local product names for already-imported SKUs
  const upstreamIds = products.map((p) => p.id);
  const localNameBySku = new Map<string, string>();
  if (upstreamIds.length) {
    const bindings = await db
      .select({
        upstreamProductId: supplierBinding.upstreamProductId,
        upstreamSkuId: supplierBinding.upstreamSkuId,
        productName: productV2.name,
        enabled: supplierBinding.enabled,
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

  return { products: enriched, total, page: Math.max(1, page), pageSize: size };
}

export async function getSupplierSourceBindingCount(source: {
  provider: SupplierProvider;
  normalizedApiOrigin: string;
  protocolVersion: string;
}) {
  const { db } = requireAdmin();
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
  // Admin UI expects `bindingCount`
  return { bindingCount: rows.length, count: rows.length };
}

export async function syncSupplierSource(source: {
  provider: SupplierProvider;
  normalizedApiOrigin: string;
  protocolVersion: string;
}) {
  const { db } = requireAdmin();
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
      .select()
      .from(supplierBinding)
      .where(
        and(
          eq(supplierBinding.provider, source.provider),
          eq(supplierBinding.normalizedApiOrigin, source.normalizedApiOrigin),
          eq(supplierBinding.protocolVersion, source.protocolVersion),
          eq(supplierBinding.enabled, true),
        ),
      )
      .limit(500);

    const adapter = await createSupplierAdapterFromAccount(account);
    let updated = 0;
    const now = new Date();
    for (const binding of bindings) {
      try {
        const sku = await adapter.getSku(binding.upstreamProductId, binding.upstreamSkuId);
        await db
          .update(supplierBinding)
          .set({
            referenceCostMinor: sku.costMinor,
            stockQuantity: sku.stockQuantity,
            remoteStatus: sku.active ? "active" : "inactive",
            lastSyncedAt: now,
            lastErrorCode: null,
            updatedAt: now,
          })
          .where(eq(supplierBinding.id, binding.id));
        updated += 1;
      } catch {
        await db
          .update(supplierBinding)
          .set({ lastErrorCode: "sync_sku_failed", updatedAt: now })
          .where(eq(supplierBinding.id, binding.id));
      }
    }

    await ensureSyncSettings(db, { lastCompletedAt: new Date(), lastStatus: "success", lastError: null });
    return { ok: true, updated, bindingCount: bindings.length };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "sync_failed";
    await ensureSyncSettings(db, { lastCompletedAt: new Date(), lastStatus: "failed", lastError: message });
    throw cause;
  }
}

export async function loadSupplierBindings(
  input: { provider?: SupplierProvider; normalizedApiOrigin?: string; search?: string } = {},
) {
  const { db } = requireAdmin();
  const conditions = [];
  if (input.provider) conditions.push(eq(supplierBinding.provider, input.provider));
  if (input.normalizedApiOrigin) conditions.push(eq(supplierBinding.normalizedApiOrigin, input.normalizedApiOrigin));
  if (input.search?.trim()) conditions.push(like(supplierBinding.upstreamSkuName, `%${input.search.trim()}%`));
  const where = conditions.length ? and(...conditions) : undefined;
  return db.select().from(supplierBinding).where(where).orderBy(asc(supplierBinding.id)).limit(200);
}

export async function loadSupplierBindingTargets() {
  const { db } = requireAdmin();
  return db
    .select({ id: productSku.id, productId: productSku.productId, productName: productV2.name })
    .from(productSku)
    .innerJoin(productV2, eq(productV2.id, productSku.productId))
    .orderBy(asc(productV2.name))
    .limit(500);
}
