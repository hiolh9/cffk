export type BuyerFormField = {
  key: string;
  label: string;
  type?: "text" | "email" | "number" | "password" | "url" | "textarea" | "select";
  required?: boolean;
  placeholder?: string;
  options?: Array<{ label: string; value: string }>;
};

export type BuyerFormDefinition = {
  fields: BuyerFormField[];
};

const KEY_RE = /^[a-z][a-z0-9_]{0,31}$/;

function asString(v: unknown): string {
  return typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
}

/** 宽松解析：后台草稿 / 缺 key / 非标准 JSON 也能尽量出字段 */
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

  const fields: BuyerFormField[] = [];
  list.forEach((item, i) => {
    if (!item || typeof item !== "object") return;
    const f = item as Record<string, unknown>;
    const label = asString(f.label) || asString(f.name) || asString(f.title) || asString(f.key);
    if (!label) return;
    let key = asString(f.key) || asString(f.name);
    if (!KEY_RE.test(key)) key = `field_${i + 1}`;
    const typeRaw = asString(f.type).toLowerCase();
    const type = (
      ["text", "email", "number", "password", "url", "textarea", "select"].includes(typeRaw)
        ? typeRaw
        : "text"
    ) as BuyerFormField["type"];
    const options = Array.isArray(f.options)
      ? (f.options as unknown[])
          .map((opt) => {
            if (typeof opt === "string") return { label: opt, value: opt };
            if (opt && typeof opt === "object") {
              const oo = opt as Record<string, unknown>;
              const v = asString(oo.value) || asString(oo.label);
              if (!v) return null;
              return { label: asString(oo.label) || v, value: v };
            }
            return null;
          })
          .filter((x): x is { label: string; value: string } => x != null)
      : undefined;

    fields.push({
      key,
      label,
      type,
      required: Boolean(f.required),
      placeholder: asString(f.placeholder) || undefined,
      options: options?.length ? options : undefined,
    });
  });

  return { fields };
}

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
