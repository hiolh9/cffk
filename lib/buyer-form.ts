export type BuyerFormFieldType =
  | "text"
  | "email"
  | "number"
  | "password"
  | "url"
  | "textarea"
  | "select";

export type BuyerFormFieldOption = {
  label: string;
  value: string;
};

export type BuyerFormField = {
  key: string;
  label: string;
  type?: BuyerFormFieldType;
  required?: boolean;
  placeholder?: string;
  options?: BuyerFormFieldOption[];
  /** Exact upstream parameter name, e.g. MooGold's `User ID`. */
  supplierKey?: string;
  /** Whether this value is forwarded to the fulfillment provider. */
  passToSupplier?: boolean;
};

export type BuyerFormDefinition = {
  fields: BuyerFormField[];
};

const KEY_RE = /^[a-z][a-z0-9_]{0,31}$/;
const ALLOWED_TYPES: BuyerFormFieldType[] = [
  "text",
  "email",
  "number",
  "password",
  "url",
  "textarea",
  "select",
];

function asString(v: unknown): string {
  return typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
}

export function isValidBuyerFormKey(key: string): boolean {
  return KEY_RE.test(asString(key));
}

function normalizeFieldsList(list: unknown[]): BuyerFormField[] {
  const fields: BuyerFormField[] = [];
  const usedKeys = new Set<string>();

  list.forEach((item, i) => {
    if (!item || typeof item !== "object") return;
    const f = item as Record<string, unknown>;
    const label =
      asString(f.label) || asString(f.name) || asString(f.title) || asString(f.key);
    if (!label) return;

    let key = asString(f.key) || asString(f.name);
    if (!KEY_RE.test(key) || usedKeys.has(key)) {
      key = `field_${i + 1}`;
      let suffix = 2;
      while (usedKeys.has(key)) {
        key = `field_${i + 1}_${suffix++}`;
      }
    }
    usedKeys.add(key);

    const typeRaw = asString(f.type).toLowerCase();
    const type: BuyerFormFieldType = ALLOWED_TYPES.includes(typeRaw as BuyerFormFieldType)
      ? (typeRaw as BuyerFormFieldType)
      : "text";

    const options = Array.isArray(f.options)
      ? (f.options as unknown[])
          .map((opt): BuyerFormFieldOption | null => {
            if (typeof opt === "string") {
              const s = opt.trim();
              return s ? { label: s, value: s } : null;
            }
            if (opt && typeof opt === "object") {
              const oo = opt as Record<string, unknown>;
              const v = asString(oo.value) || asString(oo.label);
              if (!v) return null;
              return { label: asString(oo.label) || v, value: v };
            }
            return null;
          })
          .filter((x): x is BuyerFormFieldOption => x !== null)
      : undefined;

    fields.push({
      key,
      label,
      type,
      required: Boolean(f.required),
      placeholder: asString(f.placeholder) || undefined,
      options: options?.length ? options : undefined,
      supplierKey: asString(f.supplierKey) || undefined,
      passToSupplier: f.passToSupplier !== false,
    });
  });

  return fields;
}

/** 宽松解析：兼容后台草稿、缺 key 或标准 { version: 1, fields: [...] } 格式 */
export function parseBuyerFormJson(raw: string | null | undefined): BuyerFormDefinition {
  if (raw == null || !String(raw).trim()) return { fields: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(raw));
  } catch {
    return { fields: [] };
  }

  let list: unknown[] = [];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && typeof parsed === "object") {
    const o = parsed as Record<string, unknown>;
    if (Array.isArray(o.fields)) list = o.fields;
    else if (Array.isArray(o.items)) list = o.items;
  }

  return { fields: normalizeFieldsList(list) };
}

/** 序列化给后台编辑器与数据库保存使用 */
export function serializeBuyerForm(
  input: BuyerFormDefinition | BuyerFormField[] | null | undefined,
): string {
  const rawList = Array.isArray(input) ? input : input?.fields ?? [];
  const fields = normalizeFieldsList(rawList);
  if (!fields.length) return "";
  return JSON.stringify({ version: 1, fields });
}

/** 后台保存商品时标准化 buyerFormJson（空字段返回 null） */
export function normalizeBuyerFormForSave(
  raw: string | BuyerFormDefinition | BuyerFormField[] | null | undefined,
): string | null {
  if (raw == null) return null;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const serialized = serializeBuyerForm(parseBuyerFormJson(trimmed));
    return serialized || null;
  }
  const serialized = serializeBuyerForm(raw);
  return serialized || null;
}

/** 下单时校验并清洗买家填写的表单值 */
export function validateBuyerFormValues(
  def: BuyerFormDefinition,
  values: Record<string, string> | null | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  const src = values ?? {};
  for (const f of def.fields) {
    const v = asString(src[f.key]);
    if (f.required && !v) {
      throw new Error(`BUYER_FORM_REQUIRED:${f.key}`);
    }
    if (v) out[f.key] = v;
  }
  return out;
}

/** Convert internal buyer field keys into provider parameter names. */
export function mapBuyerFormValuesToSupplier(
  def: BuyerFormDefinition,
  values: Record<string, string> | null | undefined,
): Record<string, string> {
  const mapped: Record<string, string> = {};
  for (const field of def.fields) {
    if (field.passToSupplier === false) continue;
    const value = asString(values?.[field.key]);
    if (!value) continue;
    const supplierKey = asString(field.supplierKey) || field.key;
    if (supplierKey) mapped[supplierKey] = value;
  }
  return mapped;
}
