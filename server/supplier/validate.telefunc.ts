import { and, eq, isNull, lte, or } from "drizzle-orm";
import { telefuncAction } from "@/server/telefunc-action";
import { appError } from "@/lib/app-error";
import { createDrizzleDb } from "@/database/drizzle";
import { productSku, productV2, supplierAccount, supplierBinding } from "@/database/drizzle/schema";
import { mapBuyerFormValuesToSupplier, parseBuyerFormJson, validateBuyerFormValues } from "@/lib/buyer-form";
import { createSupplierAdapterFromAccount } from "@/server/supplier/providers/factory";
import { MoogoldAdapter } from "@/server/supplier/providers/moogold";
import { requireUser } from "@/server/telefunc-context";

/**
 * Pre-checkout: MooGold product/validate with dynamic account fields.
 * Non-supplier / non-moogold → { ok: true, skip: true }.
 */
export const onValidateSupplierAccount = telefuncAction(
  async (input: { productSkuId: number; fields: Record<string, string> }) => {
    const { database } = requireUser();
    const db = createDrizzleDb(database);

    const skuId = Number(input.productSkuId);
    if (!Number.isInteger(skuId) || skuId <= 0) appError("VALIDATION_FAILED");

    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries(input.fields ?? {})) {
      const key = String(k).trim().slice(0, 64);
      const val = String(v ?? "").trim().slice(0, 200);
      if (key && val) fields[key] = val;
    }
    if (!Object.keys(fields).length) {
      return { ok: true as const, skip: true as const, message: "no_fields" };
    }

    const [sku] = await db.select().from(productSku).where(eq(productSku.id, skuId)).limit(1);
    if (!sku || sku.fulfillmentSource !== "SUPPLIER") {
      return { ok: true as const, skip: true as const, message: "not_supplier" };
    }

    const [binding] = await db
      .select()
      .from(supplierBinding)
      .where(and(eq(supplierBinding.productSkuId, skuId), eq(supplierBinding.enabled, true)))
      .limit(1);

    if (!binding) {
      return { ok: true as const, skip: true as const, message: "no_binding" };
    }
    if (binding.provider !== "moogold") {
      return { ok: true as const, skip: true as const, message: "not_moogold" };
    }

    const now = new Date();
    const accounts = await db
      .select()
      .from(supplierAccount)
      .where(
        and(
          eq(supplierAccount.provider, binding.provider),
          eq(supplierAccount.normalizedApiOrigin, binding.normalizedApiOrigin),
          eq(supplierAccount.protocolVersion, binding.protocolVersion),
          eq(supplierAccount.enabled, true),
          or(isNull(supplierAccount.cooldownUntil), lte(supplierAccount.cooldownUntil, now)),
        ),
      )
      .limit(5);

    if (!accounts.length) {
      return { ok: false as const, message: "Supplier account unavailable", code: "supplier_account_missing" };
    }

    const [product] = await db
  .select({
    buyerFormJson: productV2.buyerFormJson,
  })
  .from(productV2)
  .where(eq(productV2.id, sku.productId))
  .limit(1);

// SKU configuration overrides the product-level default.
const buyerFormJson = sku.buyerFormJson?.trim()
  ? sku.buyerFormJson
  : product?.buyerFormJson;

const definition = parseBuyerFormJson(buyerFormJson);
    let checkedFields: Record<string, string>;
    try {
      checkedFields = validateBuyerFormValues(definition, fields);
    } catch {
      return { ok: false as const, message: "Required account fields are missing", code: "buyer_form_required" };
    }
    const supplierFields = mapBuyerFormValuesToSupplier(definition, checkedFields);
    if (!Object.keys(supplierFields).length) {
      return { ok: false as const, message: "No supplier fields are configured for this product", code: "supplier_fields_missing" };
    }

    // Validate against the parent product ID; the selected variation ID is used later for quote/order calls.
    const productId = String(binding.upstreamProductId ?? "").trim();
    if (!productId) {
      return { ok: false as const, message: "Missing upstream product id", code: "upstream_product_missing" };
    }

    let lastMessage = "Account validation failed";
    let lastCode = "moogold_validate_failed";

    for (const account of accounts) {
      try {
        const adapter = await createSupplierAdapterFromAccount(account);
        if (!(adapter instanceof MoogoldAdapter)) {
          return { ok: true as const, skip: true as const, message: "not_moogold_adapter" };
        }
        const result = await adapter.validateAccount({ productId, fields: supplierFields });
        if (result.status === "valid") {
          return {
            ok: true as const,
            skip: false as const,
            validation: "valid" as const,
            username: result.username,
            message: result.message,
          };
        }
        if (result.status === "unsupported") {
          return {
            ok: true as const,
            skip: true as const,
            validation: "unsupported" as const,
            message: result.message,
            code: result.code,
          };
        }
        lastMessage = result.message;
        lastCode = result.code ?? lastCode;
        return {
          ok: false as const,
          skip: false as const,
          validation: result.status,
          message: lastMessage,
          code: lastCode,
        };
      } catch (cause) {
        lastMessage = cause instanceof Error ? cause.message : lastMessage;
        lastCode = "moogold_validate_error";
      }
    }

    return { ok: false as const, skip: false as const, validation: "api_error" as const, message: lastMessage, code: lastCode };
  },
);
