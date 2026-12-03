import { createHmac } from "node:crypto";
import { SupplierDomainError } from "../error";
import { decimalToMinor } from "../money";
import type { SupplierPurchaseResult } from "../schema";
import { supplierFetchJson } from "./http";
import type { SupplierAdapter, SupplierProduct, SupplierPurchaseContext, SupplierSku } from "./types";
import type {
  BuyerFormField,
  BuyerFormFieldOption,
} from "@/lib/buyer-form";

/**
 * Official category IDs from MooGold API documentation (list_product.category_id).
 */
export const MOOGOLD_CATEGORY_IDS = [
  50, // Direct top-up
  51, // Other Gift Cards
  538, // Google Play
  451, // Razer Gold
  765, // PSN
  766, // Garena Shells
  874, // Netflix
  992, // Spotify
  993, // Steam
  1223, // League of Legends
  1261, // Riot Access Code
  1391, // Amazon Gift Cards
  1444, // Apple Music
  2433, // iTunes
  3075, // Bilibili
  3154, // Xbox
  3351, // Astro Pay
  3381, // NetEase Pay
  3382, // iQIYI
  3563, // Roblox
  3736, // Tinder
  3737, // Nintendo
  3816, // Elder Scrolls
  3817, // Viu
  4649, // Airalo
] as const;

export const MOOGOLD_CATEGORY_OPTIONS = [
  { id: 50, name: "Direct top-up" },
  { id: 51, name: "Other Gift Cards" },
  { id: 538, name: "Google Play" },
  { id: 451, name: "Razer Gold" },
  { id: 765, name: "PSN" },
  { id: 766, name: "Garena Shells" },
  { id: 874, name: "Netflix" },
  { id: 992, name: "Spotify" },
  { id: 993, name: "Steam" },
  { id: 1223, name: "League of Legends" },
  { id: 1261, name: "Riot Access Code" },
  { id: 1391, name: "Amazon Gift Cards" },
  { id: 1444, name: "Apple Music" },
  { id: 2433, name: "iTunes" },
  { id: 3075, name: "Bilibili" },
  { id: 3154, name: "Xbox" },
  { id: 3351, name: "Astro Pay" },
  { id: 3381, name: "NetEase Pay" },
  { id: 3382, name: "iQIYI" },
  { id: 3563, name: "Roblox" },
  { id: 3736, name: "Tinder" },
  { id: 3737, name: "Nintendo" },
  { id: 3816, name: "Elder Scrolls" },
  { id: 3817, name: "Viu" },
  { id: 4649, name: "Airalo" },
] as const;

const MOOGOLD_CATALOG_CACHE_TTL_MS = 5 * 60_000;
const MOOGOLD_DETAIL_CACHE_TTL_MS = 2 * 60_000;
const MOOGOLD_REQUEST_START_INTERVAL_MS = 900;
const MOOGOLD_MAX_CONCURRENT_REQUESTS = 2;
const MOOGOLD_RATE_LIMIT_COOLDOWN_MS = 5_000;

type CatalogShell = { id: string; name: string; categoryId: number };
type CatalogSnapshot = { at: number; shells: CatalogShell[]; warnings: string[] };
type RequestState = {
  queue: Promise<void>;
  activeRequests: number;
  waiters: Array<() => void>;
  nextRequestAt: number;
};

// Best-effort isolate-level caches and limiter state. It survives adapter recreation within a warm
// Worker isolate; it is not a substitute for durable KV/DB caching across isolates.
const sharedCatalogCache = new Map<string, CatalogSnapshot>();
const sharedCategoryDirectoryCache = new Map<string, { at: number; shells: CatalogShell[] }>();
const sharedDetailCache = new Map<string, { at: number; product: SupplierProduct }>();
const sharedDetailInflight = new Map<string, Promise<SupplierProduct>>();
const sharedRequestStates = new Map<string, RequestState>();

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const asStr = (v: unknown): string | null =>
  typeof v === "string" && v.trim()
    ? v.trim()
    : typeof v === "number" && Number.isFinite(v)
      ? String(v)
      : null;

function pick(r: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = asStr(r[k]);
    if (v) return v;
  }
  const lower = Object.fromEntries(
    Object.entries(r).map(([k, v]) => [k.toLowerCase(), v]),
  );
  for (const k of keys) {
    const v = asStr(lower[k.toLowerCase()]);
    if (v) return v;
  }
  return null;
}

function money(v: string): string {
  const t = v.replace(/,/g, "").trim();
  return /^(0|[1-9]\d*)(\.\d+)?$/.test(t) ? t : "0";
}

/**
 * MooGold normally returns a stock_status flag, not a precise quantity.
 * A bare "instock" guarantees at least one unit; only an explicit stock count
 * can authorize multiple units. Missing or unknown status values fail closed.
 */
export function parseMooGoldStockAvailability(variation: Record<string, unknown>) {
  const rawStatus = pick(variation, ["stock_status", "stockStatus", "status", "availability"]);
  const status = rawStatus?.trim().toLowerCase().replace(/[\\s-]+/g, "_") ?? "";
  const rawQuantity = pick(variation, [
    "stock_quantity", "stockQuantity", "available_quantity", "availableQuantity", "stock_count", "stockCount",
  ]);
  let explicitQuantity: number | null = null;
  if (rawQuantity !== null) {
    const parsed = Number(rawQuantity);
    if (!Number.isSafeInteger(parsed) || parsed < 0) return { available: false, stockQuantity: 0 };
    explicitQuantity = parsed;
  }

  const unavailableStatuses = new Set([
    "outofstock", "out_of_stock", "soldout", "sold_out", "unavailable",
    "inactive", "disabled", "false", "0", "onbackorder", "on_backorder",
  ]);
  const availableStatuses = new Set([
    "instock", "in_stock", "available", "active", "enabled", "true", "1",
  ]);

  if (unavailableStatuses.has(status)) return { available: false, stockQuantity: 0 };
  if (availableStatuses.has(status)) {
    const stockQuantity = explicitQuantity ?? 1;
    return { available: stockQuantity > 0, stockQuantity };
  }
  if (!status && explicitQuantity !== null) {
    return { available: explicitQuantity > 0, stockQuantity: explicitQuantity };
  }
  return { available: false, stockQuantity: 0 };
}



function unwrap(body: unknown): Record<string, unknown> {
  let cur: unknown = body;
  for (let i = 0; i < 5; i += 1) {
    // Some supplier gateways wrap a single product-detail object in an array,
    // e.g. { data: [{ Product_Name, Variation: [...] }] }.
    if (Array.isArray(cur)) {
      const firstRecord = cur.find(isRec);
      if (!firstRecord) return {};
      cur = firstRecord;
      continue;
    }
    if (!isRec(cur)) return {};
    if (isRec(cur.data) || Array.isArray(cur.data)) {
      cur = cur.data;
      continue;
    }
    if (isRec(cur.result) || Array.isArray(cur.result)) {
      cur = cur.result;
      continue;
    }
    break;
  }
  return isRec(cur) ? cur : {};
}
/**
 * Parse MooGold Server List responses.
 *
 * Supports:
 * 1. Object mappings: { "Asia": "asia", "Europe": "europe" }
 * 2. Array mappings: [{ server_name: "Asia", server_id: "asia" }]
 * 3. Wrapped responses: { data: [...] }, { result: {...} }
 *
 * MooGold does not expose a universal buyer-field schema.
 * This parser only creates a Server field when actual options are returned.
 */
function parseServerOptions(body: unknown): BuyerFormFieldOption[] {
  const options: BuyerFormFieldOption[] = [];
  const seen = new Set<string>();

  const add = (labelValue: unknown, optionValue: unknown) => {
    const label = asStr(labelValue);
    const value = asStr(optionValue);

    if (!label || !value) return;

    const signature = `${label}\u0000${value}`;
    if (seen.has(signature)) return;

    seen.add(signature);
    options.push({ label, value });
  };

  const visit = (value: unknown, depth = 0): void => {
    if (depth > 6 || value == null) return;

    if (Array.isArray(value)) {
      for (const item of value) {
        if (isRec(item)) {
          const label = pick(item, [
            "server_name",
            "serverName",
            "name",
            "label",
            "server",
            "title",
            "post_title",
          ]);

          const optionValue =
            pick(item, [
              "server_id",
              "serverId",
              "id",
              "value",
              "code",
              "slug",
            ]) ?? label;

          if (label && optionValue) {
            add(label, optionValue);
          } else {
            visit(item, depth + 1);
          }
        } else {
          const scalar = asStr(item);
          if (scalar) add(scalar, scalar);
        }
      }

      return;
    }

    if (!isRec(value)) return;

    const nestedKeys = new Set([
      "servers",
      "serverlist",
      "options",
      "items",
      "list",
      "data",
      "result",
    ]);

    const nestedEntries = Object.entries(value).filter(([key, nested]) => {
      const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, "");
      return nestedKeys.has(normalizedKey) &&
        (Array.isArray(nested) || isRec(nested));
    });

    if (nestedEntries.length) {
      for (const [, nested] of nestedEntries) {
        visit(nested, depth + 1);
      }
      return;
    }

    for (const [label, raw] of Object.entries(value)) {
      const normalizedKey = label.toLowerCase();

      if (
        [
          "success",
          "ok",
          "message",
          "msg",
          "status",
          "error",
          "err_message",
        ].includes(normalizedKey)
      ) {
        continue;
      }

      if (typeof raw === "string" || typeof raw === "number") {
        add(label, raw);
      } else if (Array.isArray(raw) || isRec(raw)) {
        visit(raw, depth + 1);
      }
    }
  };

  visit(body);

  return options;
}

/**
 * Product Details can expose the exact dynamic parameters required by
 * create_order, e.g. [{ name: "User ID", type: "string" }].
 * Keep the supplier's original name as supplierKey; only key is normalized
 * for our local buyer form.
 */
const MOOGOLD_VARIATION_KEYS = new Set([
  "variation",
  "variations",
  "productvariation",
  "productvariations",
  "skus",
  "offers",
  "items",
  "variationlist",
  "variationslist",
]);

const MOOGOLD_FIELD_KEYS = new Set([
  "fields",
  "buyerfields",
  "accountfields",
  "inputfields",
  "requiredfields",
]);

/**
 * Locate field metadata at the current product/SKU level. Product-level
 * detection deliberately does not descend into Variation collections:
 * variation-specific fields are parsed and stored against their own SKU.
 */
function findMooGoldFieldDefinitions(
  value: unknown,
  options: { depth?: number; includeVariations?: boolean; visited?: Set<object> } = {},
): unknown[] | null {
  const depth = options.depth ?? 0;
  const includeVariations = options.includeVariations ?? true;
  const visited = options.visited ?? new Set<object>();
  if (depth > 8 || value == null) return null;

  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findMooGoldFieldDefinitions(item, {
        depth: depth + 1,
        includeVariations,
        visited,
      });
      if (found?.length) return found;
    }
    return null;
  }

  if (!isRec(value) || visited.has(value)) return null;
  visited.add(value);

  for (const [key, child] of Object.entries(value)) {
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (MOOGOLD_FIELD_KEYS.has(normalizedKey) && Array.isArray(child)) {
      return child;
    }
  }

  for (const [key, child] of Object.entries(value)) {
    if (child == null || typeof child !== "object") continue;
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!includeVariations && MOOGOLD_VARIATION_KEYS.has(normalizedKey)) continue;

    const found = findMooGoldFieldDefinitions(child, {
      depth: depth + 1,
      includeVariations,
      visited,
    });
    if (found?.length) return found;
  }

  return null;
}

function normalizeMooGoldFieldKey(name: string, index: number, used: Set<string>) {
  let base = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32);
  if (!base || !/^[a-z]/.test(base)) base = "field_" + (index + 1);

  let key = base;
  let suffix = 2;
  while (used.has(key)) {
    const tail = "_" + suffix++;
    key = base.slice(0, 32 - tail.length) + tail;
  }
  used.add(key);
  return key;
}

function parseMooGoldBuyerFieldsFromSources(
  sources: unknown[],
  includeVariations: boolean,
): BuyerFormField[] {
  let definitions: unknown[] | null = null;
  for (const source of sources) {
    definitions = findMooGoldFieldDefinitions(source, { includeVariations });
    if (definitions?.length) break;
  }
  if (!definitions?.length) return [];

  const usedKeys = new Set<string>();
  const usedSupplierKeys = new Set<string>();
  const fields: BuyerFormField[] = [];

  definitions.forEach((value, index) => {
    const fieldRecord = isRec(value)
      ? value
      : typeof value === "string"
        ? { name: value, type: "string" }
        : null;
    if (!fieldRecord) return;

    const name = pick(fieldRecord, ["name", "field_name", "label", "title", "key"]);
    if (!name) return;
    const supplierKey = name.trim();
    const signature = supplierKey.toLowerCase();
    if (usedSupplierKeys.has(signature)) return;
    usedSupplierKeys.add(signature);

    const rawType = (pick(fieldRecord, ["type", "data_type", "input_type"]) ?? "string").toLowerCase();
    let type: BuyerFormField["type"] = "text";
    if (["number", "numeric", "integer", "int"].includes(rawType)) type = "number";
    else if (rawType === "email") type = "email";
    else if (rawType === "password") type = "password";
    else if (rawType === "url") type = "url";
    else if (["textarea", "text_area", "multiline"].includes(rawType)) type = "textarea";
    else if (["select", "dropdown", "enum"].includes(rawType)) type = "select";

    const requiredValue = fieldRecord.required ?? fieldRecord.is_required ?? fieldRecord.mandatory;
    const requiredText = String(requiredValue ?? "").toLowerCase();
    const required = requiredValue == null
      ? true
      : !(requiredValue === false || requiredValue === 0 ||
          ["0", "false", "no", "optional"].includes(requiredText));

    const optionsValue = fieldRecord.options ?? fieldRecord.values ?? fieldRecord.choices;
    const options = optionsValue == null ? undefined : parseServerOptions(optionsValue);

    fields.push({
      key: normalizeMooGoldFieldKey(supplierKey, index, usedKeys),
      label: supplierKey,
      type,
      required,
      placeholder: pick(fieldRecord, ["placeholder", "hint", "description"]) ?? undefined,
      supplierKey,
      passToSupplier: true,
      ...(options?.length ? { options } : {}),
      autoGenerated: true,
    });
  });

  return fields;
}

function parseMooGoldBuyerFields(...sources: unknown[]): BuyerFormField[] {
  return parseMooGoldBuyerFieldsFromSources(sources, true);
}

function parseMooGoldProductBuyerFields(...sources: unknown[]): BuyerFormField[] {
  return parseMooGoldBuyerFieldsFromSources(sources, false);
}

function applyMooGoldServerOptions(fields: BuyerFormField[], options: BuyerFormFieldOption[]) {
  if (!options.length) return false;
  const index = fields.findIndex(
    (field) => (field.supplierKey ?? field.label ?? field.key).trim().toLowerCase() === "server",
  );
  if (index >= 0) {
    fields[index] = {
      ...fields[index]!,
      type: "select",
      options,
    };
    return true;
  }
  return false;
}

function isUnsupportedValidationMessage(message: string) {
  const text = message.trim();
  if (!text) return false;

  const mentionsProductOrSku = /\b(?:product|sku)\b/i.test(text);
  const saysUnsupported =
    /\b(?:not supported|unsupported|does not support|doesn't support|do not support|don't support|not available)\b/i.test(text);
  const mentionsValidation = /\bvalidat(?:e|ion)\b/i.test(text);
  const explicitlyNamesCurrentSku = /\b(?:current|this|selected)\s+sku\b/i.test(text);

  // MooGold may phrase this at the variation level rather than the parent
  // product level (e.g. "Current SKU does not support validation").
  // Validation is optional per product/SKU. Do not confuse an account-wide
  // problem or a product activation error (e.g. error 119) with this case.
  return mentionsProductOrSku && saysUnsupported &&
    (mentionsValidation || explicitlyNamesCurrentSku);
}

function isInvalidAccountMessage(message: string) {
  return /(?:\b(?:invalid|incorrect|wrong|unknown|not found|does not exist|doesn't exist)\b.{0,48}\b(?:user\s*id|player\s*id|account|character|role\s*id|server|zone\s*id)\b|\b(?:user\s*id|player\s*id|account|character|role\s*id|server|zone\s*id)\b.{0,48}\b(?:invalid|incorrect|wrong|not found|does not exist|doesn't exist)\b)/i.test(message);
}

function isDone(s: string): boolean {
  return ["completed", "complete", "success", "successful", "delivered", "done", "finished", "1"].includes(s);
}

function isFail(s: string): boolean {
  return ["failed", "fail", "cancelled", "canceled", "rejected", "error", "refunded"].includes(s);
}

function isErr(body: unknown): boolean {
  return isRec(body) && (body.success === false || body.ok === false || body.err_code != null);
}

function cardsOf(r: Record<string, unknown>): string[] {
  const d = pick(r, ["card", "cards", "code", "codes", "serial", "delivery", "voucher", "pin"]);
  return d
    ? d
        .split(/\r?\n|,/)
        .map((x) => x.trim())
        .filter(Boolean)
        .slice(0, 10000)
    : [];
}

function listItems(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  if (!isRec(body)) return [];
  for (const key of ["data", "products", "list", "result", "items"]) {
    const v = body[key];
    if (Array.isArray(v)) return v;
    if (isRec(v)) {
      for (const innerKey of ["products", "list", "items", "data"]) {
        if (Array.isArray(v[innerKey])) return v[innerKey] as unknown[];
      }
    }
  }
  return [];
}

/**
 * MooGold Partner API Adapter
 *
 * list_product -> [{ ID, post_title }]
 * product_detail -> { Product_Name, Image_URL, Variation: [{ variation_id, variation_name, variation_price, stock_status }] }
 * create_order -> product-id = variation_id
 */
export class MoogoldAdapter implements SupplierAdapter {
  private readonly requestState: RequestState;
  private readonly cacheScope: string;

  /**
   * Reserve a request slot with a maximum of two in-flight calls and a
   * conservative 650ms minimum between request starts.
   */
  private async acquireRequestSlot(): Promise<() => void> {
    const state = this.requestState;
    let releaseQueue!: () => void;
    const previous = state.queue;
    state.queue = new Promise<void>((resolve) => { releaseQueue = resolve; });
    await previous;
    try {
      while (state.activeRequests >= MOOGOLD_MAX_CONCURRENT_REQUESTS) {
        await new Promise<void>((resolve) => state.waiters.push(resolve));
      }
      const waitMs = Math.max(0, state.nextRequestAt - Date.now());
      if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
      state.activeRequests += 1;
      state.nextRequestAt = Date.now() + MOOGOLD_REQUEST_START_INTERVAL_MS;
      return () => {
        state.activeRequests = Math.max(0, state.activeRequests - 1);
        state.waiters.shift()?.();
      };
    } finally {
      releaseQueue();
    }
  }

  constructor(
    private readonly input: {
      baseUrl: string;
      partnerId: string;
      secretKey: string;
      categoryIds?: number[];
      currency: string;
      currencyDecimals: number;
      fetcher?: typeof fetch;
      now?: () => number;
    },
  ) {
    const baseUrl = (input.baseUrl || "https://moogold.com").replace(/\/+$/, "").toLowerCase();
    const categoryIds = (input.categoryIds?.length ? [...input.categoryIds] : [...MOOGOLD_CATEGORY_IDS])
      .map(Number)
      .sort((a, b) => a - b);
    this.cacheScope = `${baseUrl}|${input.partnerId}|${categoryIds.join(",")}`;
    const requestScope = `${baseUrl}|${input.partnerId}`;
    let requestState = sharedRequestStates.get(requestScope);
    if (!requestState) {
      requestState = { queue: Promise.resolve(), activeRequests: 0, waiters: [], nextRequestAt: 0 };
      sharedRequestStates.set(requestScope, requestState);
    }
    this.requestState = requestState;
  }

  async testConnection() {
    const body = await this.reqFlat("user/balance", {});
    const r = isRec(body) ? body : {};
    const nested = isRec(r.data) ? (r.data as Record<string, unknown>) : r;
    const amount =
      pick(nested, ["balance", "credit", "credits", "amount", "available_balance", "wallet_balance"]) ??
      pick(r, ["balance", "credit", "credits", "amount", "available_balance", "wallet_balance"]) ??
      (typeof nested.balance === "number" ? String(nested.balance) : null) ??
      (typeof r.balance === "number" ? String(r.balance) : null) ??
      "0";
    return {
      siteName: "MooGold",
      balance: {
        // MooGold's supplier wallet balance endpoint is always denominated in MYR.
        amountMinor: decimalToMinor(money(amount), 2),
        currency: "MYR",
      },
      raw: body,
    };
  }

  /**
   * Create a USDT-TRC20 supplier-wallet reload order. This only creates the
   * payment request and returns MooGold's one-time address; it never signs
   * or broadcasts a blockchain transaction.
   */
  async reloadBalance(amountInput: string) {
    const amount = String(amountInput ?? "").trim();
    if (!/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
      throw new SupplierDomainError("moogold_reload_amount_invalid", 400, "A positive USDT amount with at most 2 decimals is required");
    }
    const normalizedRequested = Number(amount).toFixed(2);
    const body = await this.reqFlat("user/reload_balance", {
      payment_method: "usdt-trc20-payment-gateway",
      amount: normalizedRequested,
    });
    const raw = unwrap(body);
    const orderId = pick(raw, ["order_id", "orderId", "id"]) ?? pick(isRec(body) ? body : {}, ["order_id", "orderId", "id"]);
    const paymentAddress = pick(raw, ["payment_address", "paymentAddress", "address"]) ?? pick(isRec(body) ? body : {}, ["payment_address", "paymentAddress", "address"]);
    const returnedAmount = pick(raw, ["amount", "payable_amount", "payableAmount"]) ?? pick(isRec(body) ? body : {}, ["amount", "payable_amount", "payableAmount"]);
    const walletCurrency = (pick(raw, ["wallet_currency", "walletCurrency", "currency"]) ?? pick(isRec(body) ? body : {}, ["wallet_currency", "walletCurrency", "currency"]) ?? "").toUpperCase();
    if (!orderId || !/^\d+$/.test(orderId) || !paymentAddress || !/^T[1-9A-HJ-NP-Za-km-z]{25,36}$/.test(paymentAddress) || walletCurrency !== "USD" || !returnedAmount) {
      throw new SupplierDomainError("moogold_reload_response_invalid", 502, "MooGold reload order response is missing a valid order ID, TRON address, amount or wallet currency");
    }
    const amountMatch = /^(\d+(?:\.\d{1,2})?)\s*USDT$/i.exec(returnedAmount.trim());
    if (!amountMatch || Number(amountMatch[1]).toFixed(2) !== normalizedRequested) {
      throw new SupplierDomainError("moogold_reload_amount_mismatch", 502, "MooGold returned a reload amount that does not match the request");
    }
    return {
      orderId,
      paymentAddress,
      amount: returnedAmount.trim(),
      requestedAmount: normalizedRequested,
      paymentMethod: "usdt-trc20-payment-gateway" as const,
      walletCurrency,
      network: "TRC20" as const,
    };
  }

  listProductCategories() {
    const allowedCategoryIds = this.input.categoryIds?.length
      ? this.input.categoryIds.map(Number)
      : [...MOOGOLD_CATEGORY_IDS];
    return MOOGOLD_CATEGORY_OPTIONS.filter((category) => allowedCategoryIds.includes(category.id));
  }

  async listProductDirectory(input: {
    categoryId: number;
    forceRefresh?: boolean;
  }) {
    const categoryId = Number(input.categoryId);
    const allowedCategoryIds = this.input.categoryIds?.length
      ? this.input.categoryIds.map(Number)
      : [...MOOGOLD_CATEGORY_IDS];
    if (!Number.isSafeInteger(categoryId) || !allowedCategoryIds.includes(categoryId)) {
      throw new SupplierDomainError(
        "moogold_product_category_required",
        400,
        "A valid MooGold category ID is required to load this category",
      );
    }

    const cacheKey = `${this.cacheScope}|category:${categoryId}`;
    const now = this.input.now?.() ?? Date.now();
    const cached = sharedCategoryDirectoryCache.get(cacheKey);
    if (!input.forceRefresh && cached && now - cached.at < MOOGOLD_CATALOG_CACHE_TTL_MS) {
      return { products: cached.shells, total: cached.shells.length };
    }

    const body = await this.listCategoryWithRetry(categoryId);
    const seen = new Set<string>();
    const shells: CatalogShell[] = [];
    for (const item of listItems(body)) {
      if (!isRec(item)) continue;
      const id = pick(item, ["ID", "id", "product_id", "product-id", "Product_ID"]);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const name =
        pick(item, ["post_title", "Post_Title", "Product_Name", "product_name", "name", "title"]) ??
        `MooGold #${id}`;
      shells.push({ id, name, categoryId });
    }
    sharedCategoryDirectoryCache.set(cacheKey, { at: now, shells });
    if (sharedCategoryDirectoryCache.size > 500) {
      const oldestKey = sharedCategoryDirectoryCache.keys().next().value;
      if (oldestKey) sharedCategoryDirectoryCache.delete(oldestKey);
    }
    return { products: shells, total: shells.length };
  }

  async listProducts(input: {
    page: number;
    pageSize: number;
    includeInactive?: boolean;
    forceRefresh?: boolean;
  }) {
    const { shells, warnings } = await this.catalog(Boolean(input.forceRefresh));
    const start = Math.max(0, (input.page - 1) * input.pageSize);
    const end = start + input.pageSize;

    // The admin catalog requests includeInactive=true. Hydrate only the
    // requested page: MooGold's list endpoint returns product IDs, while
    // Product Detail must be called separately for each product's Variations.
    if (input.includeInactive) {
      return {
        products: await this.loadDetails(shells.slice(start, end)),
        total: shells.length,
        warnings,
      };
    }

    // Keep the active-only behavior for callers that do not request inactive items.
    const filtered = (await this.loadDetails(shells)).filter((product) => product.active);
    return {
      products: filtered.slice(start, end),
      total: filtered.length,
      warnings,
    };
  }

  async getProduct(
    productId: string,
    categoryIdHint?: number,
    options?: { forceRefresh?: boolean },
  ): Promise<SupplierProduct> {
    const cachedCatalog = sharedCatalogCache.get(this.cacheScope);
    const knownShell = cachedCatalog?.shells.find((shell) => shell.id === productId);
    const categoryId = categoryIdHint ?? knownShell?.categoryId;
    const allowedCategoryIds = this.input.categoryIds?.length
      ? this.input.categoryIds.map(Number)
      : [...MOOGOLD_CATEGORY_IDS];

    if (!productId || !Number.isSafeInteger(categoryId) || !allowedCategoryIds.includes(categoryId!)) {
      throw new SupplierDomainError(
        "moogold_product_category_required",
        400,
        "A valid MooGold category ID is required to import this product",
      );
    }

    const cacheKey = `${this.cacheScope}|${categoryId}:${productId}`;
    const now = this.input.now?.() ?? Date.now();
    const cached = sharedDetailCache.get(cacheKey);
    if (!options?.forceRefresh && cached && now - cached.at < MOOGOLD_DETAIL_CACHE_TTL_MS) return cached.product;

    const product = await this.detailWithRetry(productId, categoryId!, knownShell?.name);

    // Product-level and variation-level field metadata are both supported.
    // Do not apply the generic category-50 fallback if the details response
    // already supplied SKU-specific fields.
    const hasVariationFields = product.skus.some((sku) => Boolean(sku.buyerFields?.length));
    const fallbackUserIdField: BuyerFormField = {
      key: "user_id",
      label: "User ID",
      type: "text",
      required: true,
      placeholder: "Enter the account / player User ID",
      supplierKey: "User ID",
      passToSupplier: true,
      autoGenerated: true,
    };
    const buyerFields: BuyerFormField[] = product.buyerFields?.length
      ? [...product.buyerFields]
      : categoryId === 50 && !hasVariationFields
        ? [fallbackUserIdField]
        : [];

    // When some variations publish their own field metadata and other
    // direct-top-up variations do not, keep the legacy User ID fallback
    // scoped to only the variations which have no metadata.
    if (categoryId === 50 && hasVariationFields && !product.buyerFields?.length) {
      product.skus = product.skus.map((sku) =>
        sku.buyerFields?.length ? sku : { ...sku, buyerFields: [fallbackUserIdField] },
      );
    }

    // Server List describes the product's server choices. Enrich whichever
    // level declared the Server field, avoiding duplicate product/SKU fields.
    try {
      const serverBody = await this.reqFlat("product/server_list", {
        product_id: /^\d+$/.test(productId)
          ? Number(productId)
          : productId,
      });
      const serverOptions = parseServerOptions(serverBody);

      if (serverOptions.length > 0) {
        let serverFieldFound = applyMooGoldServerOptions(buyerFields, serverOptions);
        product.skus = product.skus.map((sku) => {
          if (!sku.buyerFields?.length) return sku;
          const skuFields = [...sku.buyerFields];
          if (applyMooGoldServerOptions(skuFields, serverOptions)) serverFieldFound = true;
          return { ...sku, buyerFields: skuFields };
        });

        if (!serverFieldFound) {
          buyerFields.push({
            key: "server",
            label: "Server",
            type: "select",
            required: true,
            placeholder: "Select server",
            supplierKey: "Server",
            passToSupplier: true,
            options: serverOptions,
            autoGenerated: true,
          });
        }
      }
    } catch {
      // Server List is optional. Keep the fields from Product Details if this
      // endpoint is unavailable so the buyer can still enter the Server value.
    }

    product.buyerFields = buyerFields;
    sharedDetailCache.set(cacheKey, { at: this.input.now?.() ?? Date.now(), product });
    if (sharedDetailCache.size > 5_000) {
      const oldestKey = sharedDetailCache.keys().next().value;
      if (oldestKey) sharedDetailCache.delete(oldestKey);
    }
    return product;
  }

  async getSku(productId: string, skuId: string): Promise<SupplierSku> {
    const detail = await this.detail(productId);
    const sku = detail.skus.find((s) => s.id === skuId);
    if (!sku) {
      throw new SupplierDomainError("supplier_sku_not_found", 404, "Supplier SKU was not found");
    }
    return sku;
  }

  async validateAccount(input: {
    productId: string;
    fields: Record<string, string>;
  }): Promise<
    | { status: "valid"; username: string | null; message: string }
    | { status: "invalid_account"; message: string; code?: string }
    | { status: "unsupported"; message: string; code?: string }
    | { status: "api_error"; message: string; code?: string }
  > {
    const productId = String(input.productId ?? "").trim();
    if (!productId) {
      return {
        status: "api_error" as const,
        message: "Missing MooGold validation product ID",
        code: "moogold_validate_product_id_missing",
      };
    }

    // Validate Product's documented example sends product-id as a string.
    // Keep this endpoint's wire format separate from Create Order.
    const data: Record<string, string | number> = {
      "product-id": productId,
    };
    for (const [k, v] of Object.entries(input.fields ?? {})) {
      if (!k || v == null) continue;
      const key = String(k).trim();
      const val = String(v).trim();
      if (!key || !val) continue;
      if (["product-id", "product_id", "category", "Category", "quantity"].includes(key)) continue;
      data[key] = val;
    }

    const classifyFailure = (message: string, code?: string) => {
      if (isUnsupportedValidationMessage(message)) {
        return { status: "unsupported" as const, message, code };
      }
      if (isInvalidAccountMessage(message)) {
        return { status: "invalid_account" as const, message, code };
      }
      // Unknown/rejected responses are not proof that the player's account is
      // invalid. Keep checkout fail-closed until the upstream response is understood.
      return { status: "api_error" as const, message, code };
    };

    try {
      const body = await this.reqNested("product/validate", data);
      const rec = isRec(body) ? body : {};
      const statusRaw = rec.status;
      const normalizedStatus = String(statusRaw ?? "").trim().toLowerCase();
      const statusTrue =
        statusRaw === true ||
        statusRaw === 1 ||
        normalizedStatus === "true" ||
        normalizedStatus === "success";
      const message = String(
        rec.message ?? rec.msg ?? rec.err_message ?? rec.error_message ??
          (statusTrue ? "Account has been validated." : "Validation failed"),
      );
      const username =
        typeof rec.username === "string" && rec.username.trim()
          ? rec.username.trim()
          : typeof rec.Username === "string" && rec.Username.trim()
            ? rec.Username.trim()
            : null;
      if (statusTrue) return { status: "valid", username, message };

      const codeValue = rec.err_code ?? rec.error_code ?? rec.code;
      const code = codeValue == null ? "moogold_validate_rejected" : String(codeValue);
      return classifyFailure(message || "Account validation failed", code);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "MooGold validate request failed";
      const code = cause instanceof SupplierDomainError ? cause.code : "moogold_validate_error";
      return classifyFailure(message, code);
    }
  }

  async submitOrder(input: {
    skuId: string;
    quantity: number;
    requestNo: string;
    callbackUrl: string;
    traceId: string;
    purchaseContext?: SupplierPurchaseContext;
    fields?: Record<string, string>;
  }): Promise<SupplierPurchaseResult> {
    const category =
      asStr(input.purchaseContext?.code) ??
      asStr(input.purchaseContext?.widget?.category) ??
      asStr(input.purchaseContext?.widget?.Category) ??
      "50";
    const data: Record<string, string | number> = {
      category: Number(category) || category,
      "product-id": /^\d+$/.test(input.skuId) ? Number(input.skuId) : input.skuId,
      quantity: input.quantity,
    };
    for (const [k, v] of Object.entries(input.purchaseContext?.widget ?? {})) {
      if (k === "category" || k === "Category" || k === "product-id" || v == null || v === "") continue;
      data[k] = v;
    }
    for (const [key, value] of Object.entries(input.fields ?? {})) {
      const normalizedKey = String(key).trim();
      const normalizedValue = String(value ?? "").trim();
      if (!normalizedKey || !normalizedValue || ["category", "Category", "product-id", "product_id", "quantity"].includes(normalizedKey)) continue;
      data[normalizedKey] = normalizedValue;
    }
    try {
      const body = await this.reqNested("order/create_order", data, input.requestNo);
      const r = unwrap(body);
      const orderId =
        pick(r, ["order_id", "orderId", "id", "order_number", "order_no"]) ??
        pick(isRec(body) ? body : {}, ["order_id", "orderId", "id"]);
      const status = (pick(r, ["status", "order_status", "state"]) ?? "processing").toLowerCase();
      if (isFail(status) || isErr(body)) {
        return {
          status: "definitively_failed",
          errorCode: pick(r, ["error_code", "code", "message", "err_message"]) ?? "moogold_order_rejected",
        };
      }
      if (!orderId) {
        return { status: "uncertain", upstreamOrderId: null, errorCode: "moogold_order_id_missing" };
      }
      if (isDone(status)) {
        const cards = cardsOf(r);
        return {
          status: "supplied",
          upstreamOrderId: orderId,
          cards: cards.length ? cards : [`MooGold order ${orderId} completed`],
        };
      }
      return { status: "processing", upstreamOrderId: orderId };
    } catch (cause) {
      if (cause instanceof SupplierDomainError && cause.status >= 400 && cause.status < 500) {
        return { status: "definitively_failed", errorCode: cause.code };
      }
      return {
        status: "uncertain",
        upstreamOrderId: null,
        errorCode: cause instanceof SupplierDomainError ? cause.code : "moogold_request_uncertain",
      };
    }
  }

  async reconcileOrder(input: {
    upstreamOrderId: string | null;
    skuId: string;
    quantity: number;
    requestNo: string;
    callbackUrl: string;
    traceId: string;
    purchaseContext?: SupplierPurchaseContext;
  }): Promise<SupplierPurchaseResult> {
    try {
      // When create_order timed out or its response was lost, MooGold's
      // partnerOrderId is the only durable lookup key available to us.
      // Never resubmit create_order: query the documented Partner Order ID
      // endpoint using the exact ID already sent in the original request.
      const body = input.upstreamOrderId
        ? await this.reqFlat("order/order_detail", {
            order_id: /^\d+$/.test(input.upstreamOrderId)
              ? Number(input.upstreamOrderId)
              : input.upstreamOrderId,
          })
        : await this.reqFlat("order/order_detail_partner_id", {
            partner_order_id: input.requestNo,
          });
      const r = unwrap(body);
      const orderId =
        pick(r, ["order_id", "orderId", "id", "order_number", "order_no"]) ??
        (input.upstreamOrderId ?? null);
      const status = (pick(r, ["order_status", "status", "state"]) ?? "processing").toLowerCase();

      // A successful-looking lookup without a MooGold order ID is not proof
      // that we can safely mark the delivery complete.
      if (!orderId) {
        return {
          status: "uncertain",
          upstreamOrderId: null,
          errorCode: "moogold_partner_order_id_missing",
        };
      }
      if (isFail(status)) {
        const upstreamReason = pick(r, ["error_code", "code", "message"]) ?? "moogold_order_failed";
        return {
          status: "definitively_failed",
          // Explicit marker: this failure came from MooGold's order-detail
          // endpoint for an existing upstream order ID. Only this terminal
          // confirmation makes it safe to replace the API fulfilment with manual.
          errorCode: "supplier_upstream_order_terminal:" + upstreamReason.slice(0, 140),
        };
      }
      if (isDone(status)) {
        const cards = cardsOf(r);
        return {
          status: "supplied",
          upstreamOrderId: orderId,
          cards: cards.length ? cards : [`MooGold order ${orderId} completed`],
        };
      }
      return { status: "processing", upstreamOrderId: orderId };
    } catch (cause) {
      return {
        status: "uncertain",
        upstreamOrderId: input.upstreamOrderId,
        // e.g. MooGold error 421 means this Partner Order ID was not found.
        // Keep it uncertain: a missing lookup result is not permission to submit again.
        errorCode: cause instanceof SupplierDomainError ? cause.code : "moogold_reconcile_uncertain",
      };
    }
  }

  private async catalog(force: boolean): Promise<{
    shells: CatalogShell[];
    warnings: string[];
  }> {
    const now = this.input.now?.() ?? Date.now();
    const cached = sharedCatalogCache.get(this.cacheScope);
    if (!force && cached && now - cached.at < MOOGOLD_CATALOG_CACHE_TTL_MS) {
      return { shells: cached.shells, warnings: cached.warnings };
    }

    const ids = (
      this.input.categoryIds?.length ? this.input.categoryIds : [...MOOGOLD_CATEGORY_IDS]
    ).map(Number);
    const seen = new Set<string>();
    const shells: CatalogShell[] = [];
    const warnings: string[] = [];
    const failedCategories = new Set<number>();
    let firstCategoryError: unknown = null;

    for (const [index, categoryId] of ids.entries()) {
      try {
        const body = await this.listCategoryWithRetry(categoryId);
        for (const item of listItems(body)) {
          if (!isRec(item)) continue;
          const id = pick(item, ["ID", "id", "product_id", "product-id", "Product_ID"]);
          if (!id || seen.has(id)) continue;
          seen.add(id);
          const name =
            pick(item, ["post_title", "Post_Title", "Product_Name", "product_name", "name", "title"]) ??
            `MooGold #${id}`;
          shells.push({ id, name, categoryId });
        }
      } catch (cause) {
        firstCategoryError ??= cause;
        failedCategories.add(categoryId);
        const message = cause instanceof Error ? cause.message : "Unknown upstream error";
        warnings.push(`MooGold category ${categoryId} could not be loaded: ${message}`);
        const transientUpstreamFailure = cause instanceof SupplierDomainError && (
          cause.status === 429 ||
          cause.status >= 500 ||
          cause.code === "supplier_request_timeout" ||
          cause.code === "supplier_network_error" ||
          cause.code === "supplier_response_read_failed" ||
          cause.code === "supplier_request_uncertain"
        );
        if (transientUpstreamFailure) {
          // A rate-limit or transport failure is likely to affect the next
          // categories too. Stop the refresh and reuse stale IDs where possible.
          const pendingCategoryIds = ids.slice(index + 1);
          for (const pendingCategoryId of pendingCategoryIds) failedCategories.add(pendingCategoryId);
          if (pendingCategoryIds.length > 0) {
            warnings.push("Stopped the remaining category requests after a temporary MooGold upstream failure.");
          }
          break;
        }
      }
    }

    // If an upstream category failed, keep its last known product IDs instead
    // of making products disappear from the admin catalog.
    if (cached && failedCategories.size) {
      for (const shell of cached.shells) {
        if (failedCategories.has(shell.categoryId) && !seen.has(shell.id)) {
          seen.add(shell.id);
          shells.push(shell);
        }
      }
    }

    if (shells.length === 0 && firstCategoryError) {
      if (cached) {
        return {
          shells: cached.shells,
          warnings: [...warnings, "MooGold refresh failed; showing the last cached catalog snapshot."],
        };
      }
      throw firstCategoryError;
    }

    // Product detail snapshots are independent of the product-ID directory; keep them cached.
    sharedCatalogCache.set(this.cacheScope, { at: now, shells, warnings });
    return { shells, warnings };
  }

  private async listCategoryWithRetry(categoryId: number): Promise<unknown> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.reqFlat("product/list_product", { category_id: categoryId });
      } catch (cause) {
        lastError = cause;
        const retryable =
          cause instanceof SupplierDomainError &&
          cause.code !== "supplier_response_not_json" &&
          (cause.status === 429 ||
            cause.status >= 500 ||
            cause.code === "supplier_request_uncertain" ||
            cause.code === "supplier_upstream_error" ||
            cause.code === "supplier_request_timeout" ||
            cause.code === "supplier_network_error" ||
            cause.code === "supplier_response_read_failed");
        if (!retryable || attempt === 2) throw cause;
        const backoffMs = cause instanceof SupplierDomainError && cause.status === 429
          ? 2_000 * 2 ** attempt
          : 1_000 * 2 ** attempt;
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new SupplierDomainError("moogold_catalog_failed", 502, "MooGold catalog request failed");
  }

  private async loadCachedDetail(shell: CatalogShell): Promise<SupplierProduct> {
    const cacheKey = `${this.cacheScope}|${shell.categoryId}:${shell.id}`;
    const now = this.input.now?.() ?? Date.now();
    const cached = sharedDetailCache.get(cacheKey);
    if (cached && now - cached.at < MOOGOLD_DETAIL_CACHE_TTL_MS) return cached.product;
    if (cached) sharedDetailCache.delete(cacheKey);

    const existing = sharedDetailInflight.get(cacheKey);
    if (existing) return existing;

    const request = this.detailWithRetry(shell.id, shell.categoryId, shell.name)
      .then((product) => {
        sharedDetailCache.set(cacheKey, { at: this.input.now?.() ?? Date.now(), product });
        if (sharedDetailCache.size > 5_000) {
          const oldestKey = sharedDetailCache.keys().next().value;
          if (oldestKey) sharedDetailCache.delete(oldestKey);
        }
        return product;
      })
      .finally(() => {
        sharedDetailInflight.delete(cacheKey);
      });
    sharedDetailInflight.set(cacheKey, request);
    return request;
  }

  private async loadDetails(
    shells: { id: string; name: string; categoryId: number }[],
  ): Promise<SupplierProduct[]> {
    const results: SupplierProduct[] = new Array(shells.length);
    const concurrency = MOOGOLD_MAX_CONCURRENT_REQUESTS;
    for (let offset = 0; offset < shells.length; offset += concurrency) {
      const chunk = shells.slice(offset, offset + concurrency);
      const details = await Promise.all(chunk.map(async (shell) => {
        try {
          return await this.loadCachedDetail(shell);
        } catch (cause) {
          // Preserve the product shell and the supplier error so that the admin
          // catalog can explain why this product has no importable SKU.
          return {
            id: shell.id,
            name: shell.name,
            description: "",
            imageUrls: [] as string[],
            categoryNames: [String(shell.categoryId)],
            active: false,
            skus: [],
            detailError: cause instanceof Error ? cause.message : "Unable to load MooGold product details",
          } satisfies SupplierProduct;
        }
      }));
      results.splice(offset, details.length, ...details);
    }
    return results;
  }

  private extractVariations(raw: Record<string, unknown>): Record<string, unknown>[] {
    const variationKeys = new Set([
      "variation",
      "variations",
      "productvariation",
      "productvariations",
      "skus",
      "offers",
      "items",
      "variationlist",
      "variationslist",
    ]);
    const wrapperKeys = new Set([
      "product",
      "data",
      "result",
      "payload",
      "detail",
      "productdetail",
      "productinfo",
      "response",
    ]);
    const visited = new Set<object>();

    const visit = (value: unknown, depth: number): Record<string, unknown>[] | null => {
      if (depth > 6 || !isRec(value) || visited.has(value)) return null;
      visited.add(value);

      // Search for the variation collection before descending into wrappers.
      for (const [key, candidate] of Object.entries(value)) {
        const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, "");
        if (!variationKeys.has(normalizedKey)) continue;
        if (Array.isArray(candidate)) {
          const records = candidate.filter(isRec);
          if (records.length) return records;
        } else if (isRec(candidate)) {
          const records = Object.values(candidate).filter(isRec);
          if (records.length) return records;
        }
      }

      for (const [key, nested] of Object.entries(value)) {
        const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, "");
        if (!wrapperKeys.has(normalizedKey)) continue;
        if (Array.isArray(nested)) {
          for (const item of nested) {
            const found = visit(item, depth + 1);
            if (found?.length) return found;
          }
        } else {
          const found = visit(nested, depth + 1);
          if (found?.length) return found;
        }
      }
      return null;
    };

    return visit(raw, 0) ?? [];
  }

  private parsePriceText(v: Record<string, unknown>): string {
    const rawPrice =
      pick(v, [
        "variation_price",
        "variationPrice",
        "Variation_Price",
        "price",
        "sale_price",
        "regular_price",
        "partner_price",
        "unit_price",
        "cost",
        "amount",
      ]) ?? "";
    const cleaned = rawPrice.replace(/[^0-9.]/g, "").trim();
    if (!cleaned) return "0";
    const match = cleaned.match(/^(0|[1-9]\d*)(\.\d+)?$/);
    return match ? match[0] : "0";
  }

  private async detailWithRetry(
    productId: string,
    categoryHint = 50,
    nameHint?: string,
  ): Promise<SupplierProduct> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.detail(productId, categoryHint, nameHint);
      } catch (cause) {
        lastError = cause;
        const retryable =
          cause instanceof SupplierDomainError &&
          cause.code !== "supplier_response_not_json" &&
          (cause.status === 429 ||
            cause.status >= 500 ||
            cause.code === "supplier_request_uncertain" ||
            cause.code === "supplier_upstream_error" ||
            cause.code === "supplier_request_timeout" ||
            cause.code === "supplier_network_error" ||
            cause.code === "supplier_response_read_failed" ||
            cause.code === "invalid_supplier_response");
        if (!retryable || attempt === 2) throw cause;
        const backoffMs = cause instanceof SupplierDomainError && cause.status === 429
          ? 2_000 * 2 ** attempt
          : 1_000 * 2 ** attempt;
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new SupplierDomainError("moogold_product_detail_failed", 502, "MooGold product detail request failed");
  }

  private async detail(productId: string, categoryHint = 50, nameHint?: string): Promise<SupplierProduct> {
    const body = await this.reqFlat("product/product_detail", {
      product_id: /^\d+$/.test(productId) ? Number(productId) : productId,
    });
    const raw = unwrap(body);
    const mapped = this.mapDetail(raw, productId, categoryHint, nameHint);
    if (!mapped) {
      throw new SupplierDomainError(
        "moogold_product_detail_invalid",
        502,
        "MooGold returned an unsupported product detail response",
      );
    }
    return mapped;
  }
  private mapDetail(
    raw: Record<string, unknown>,
    productId: string,
    categoryId: number,
    nameHint?: string,
  ): SupplierProduct | null {
    const productRec = isRec(raw.product)
      ? raw.product
      : Array.isArray(raw.product)
        ? raw.product.find(isRec) ?? raw
        : raw;
    const name =
      pick(productRec, ["Product_Name", "product_name", "name", "post_title", "title"]) ??
      pick(raw, ["Product_Name", "product_name", "name", "post_title", "title"]) ??
      nameHint ??
      `MooGold #${productId}`;
    const image =
      pick(productRec, ["Image_URL", "image_url", "image", "img", "thumbnail"]) ??
      pick(raw, ["Image_URL", "image_url", "image", "img", "thumbnail"]);
    const description =
      pick(productRec, ["description", "detail", "product_description"]) ??
      pick(raw, ["description", "detail", "product_description"]) ??
      "";

    const vars = this.extractVariations(raw);

    const productBuyerFields = parseMooGoldProductBuyerFields(raw, productRec);
    const skus: SupplierSku[] = vars.map((v, idx) => {
      const skuId =
        pick(v, [
          "variation_id",
          "variationId",
          "Variation_ID",
          "id",
          "ID",
          "sku_id",
          "product_id",
          "product-id",
        ]) ?? productId + ":" + idx;
      const stock = parseMooGoldStockAvailability(v);
      const inStock = stock.available;
      const priceStr = this.parsePriceText(v);
      const costMinor = decimalToMinor(money(priceStr), this.input.currencyDecimals);
      const hasValidPrice = BigInt(costMinor) > 0n;
      const skuBuyerFields = parseMooGoldBuyerFields(v);

      return {
        id: skuId,
        name:
          pick(v, ["variation_name", "variationName", "Variation_Name", "name", "title", "label"]) ??
          name + " #" + (idx + 1),
        costMinor,
        stockQuantity: stock.stockQuantity,
        active: inStock && hasValidPrice,
        ...(skuBuyerFields.length ? { buyerFields: skuBuyerFields } : {}),
        purchaseContext: {
          code: String(categoryId),
          widget: { category: String(categoryId) },
        },
      };
    });

    return {
      id: productId,
      name,
      description,
      imageUrls: image ? [image] : [],
      categoryNames: [String(categoryId)],
      active: skus.some((s) => s.active),
      ...(productBuyerFields.length ? { buyerFields: productBuyerFields } : {}),
      skus,
    };
  }

  private reqFlat(path: string, fields: Record<string, unknown>) {
    return this.send(path, { path, ...fields });
  }

  private reqNested(path: string, data: Record<string, unknown>, partnerOrderId?: string) {
    const payload: Record<string, unknown> = { path, data };
    if (partnerOrderId) payload.partnerOrderId = partnerOrderId;
    return this.send(path, payload);
  }

  private async send(path: string, payloadObject: Record<string, unknown>) {
    const release = await this.acquireRequestSlot();
    try {
      const origin = (this.input.baseUrl || "https://moogold.com").replace(/\/+$/, "");
      const base = origin.replace(/\/wp-json\/v1\/api\/?$/i, "");
      const url = `${base}/wp-json/v1/api/${path}`;
      const payload = JSON.stringify(payloadObject);
      const timestamp = String(Math.floor((this.input.now?.() ?? Date.now()) / 1000));
      const auth = createHmac("sha256", this.input.secretKey)
        .update(payload + timestamp + path)
        .digest("hex");
      const authBasic = btoa(`${this.input.partnerId}:${this.input.secretKey}`);
      const { status, body } = await supplierFetchJson(
        this.input.fetcher ?? fetch,
        url,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            timestamp,
            auth,
            Authorization: `Basic ${authBasic}`,
          },
          body: payload,
        },
        path === "product/list_product"
          ? { maxResponseBytes: 10 * 1024 * 1024, context: "MooGold product list" }
          : { context: `MooGold ${path}` },
      );
      if (status === 401 || status === 403) {
        throw new SupplierDomainError("supplier_account_auth_failed", status, "MooGold authentication failed");
      }
      if (status === 429) {
        throw new SupplierDomainError(
          "supplier_rate_limited",
          429,
          `MooGold ${path} was rate limited (HTTP 429)`,
        );
      }
      if (status >= 500) {
        throw new SupplierDomainError(
          "supplier_upstream_error",
          status,
          `MooGold ${path} returned HTTP ${status}`,
        );
      }
      if (status >= 400) {
        const upstreamCode = isRec(body) ? pick(body, ["err_code", "error_code", "code"]) : null;
        throw new SupplierDomainError(
          upstreamCode ? "moogold_api_" + upstreamCode : "moogold_request_failed",
          status,
          (isRec(body) && pick(body, ["message", "error", "err_msg", "err_message"])) ||
            "MooGold request was rejected",
        );
      }
      if (isErr(body)) {
        const upstreamCode = isRec(body) ? pick(body, ["err_code", "error_code", "code"]) : null;
        throw new SupplierDomainError(
          upstreamCode ? "moogold_api_" + upstreamCode : "moogold_request_failed",
          400,
          (isRec(body) && pick(body, ["message", "error", "err_msg", "err_message"])) ||
            "MooGold request was rejected",
        );
      }
      return body;
    } catch (cause) {
      if (cause instanceof SupplierDomainError && cause.status === 429) {
        this.requestState.nextRequestAt = Math.max(
          this.requestState.nextRequestAt,
          Date.now() + MOOGOLD_RATE_LIMIT_COOLDOWN_MS,
        );
      }
      throw cause;
    } finally {
      release();
    }
  }
}
