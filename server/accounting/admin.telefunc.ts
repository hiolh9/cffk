import { and, asc, desc, eq, inArray, like, or } from "drizzle-orm";
import { acctAccount, order, productSku, productV2, supplierBinding } from "@/database/drizzle/schema";
import { auditLog } from "@/database/drizzle/schema-accounting";
import { appError } from "@/lib/app-error";
import { telefuncAction } from "@/server/telefunc-action";
import { requireAdmin, requireAdminSecure } from "@/server/telefunc-context";
import { createSupplierOrder } from "@/server/supplier/purchase";
import { processSupplierOrder } from "@/server/supplier/process";
import { deliverPaidOrder } from "@/server/order/service";
import { generateOrderNo } from "@/server/order/order-number";
import { enqueueOrderEvent, notifyOrderEmailEvents } from "@/server/email/order-events";
import { writeAuditLog } from "./audit";
import { recordAcctSaleFromPaidOrder } from "./settlement";

import { ledgerToCsv, listLedgerRows } from "./ledger";
import { buildMonthlyExportPack } from "./monthly-export";
import { ensureOrderInvoiceSnapshot } from "./invoice";
import { normalizeAdminContactEmail, assertAdminSupplierValidate } from "@/server/order/admin-validate";
import {
  recordPrepaymentTopup,
  recordPrepaymentTopupFromOwnerClearing,
  recordSupplierWalletRefund,
  recordPlatformFeeFromWallet,
  buildStatementWithOpening,
  exportMonthlySupplierCogsCsv,
  formatWalletStatementText,
} from "./supplier-wallet";
import { applyTaxNexusToPaidOrder } from "@/server/tax/apply-tax-nexus";
import { applyProductTaxCategoryToPaidOrder } from "@/server/tax/apply-tax-category";
import { parseBuyerFormJson, validateBuyerFormValues } from "@/lib/buyer-form";
import { resolveSupplierBuyerFormJson } from "@/server/supplier/validation-result";
import { isManualBankOrderQuantityAllowed } from "@/server/order/manual-bank-order";

export const onListAccountingLedger = telefuncAction(async (input?: {
  startDate?: string;
  endDate?: string;
  query?: string;
  page?: number;
  pageSize?: number;
}) => {
  const { database } = requireAdmin();
  const start = input?.startDate ? new Date(input.startDate) : undefined;
  const end = input?.endDate ? new Date(input.endDate) : undefined;
  if (start && Number.isNaN(start.getTime())) appError("DATE_INVALID");
  if (end && Number.isNaN(end.getTime())) appError("DATE_INVALID");
  return listLedgerRows(database, {
    start,
    end,
    query: input?.query,
    page: input?.page,
    pageSize: input?.pageSize,
  });
});

export const onExportAccountingCsv = telefuncAction(async (input?: {
  startDate?: string;
  endDate?: string;
  query?: string;
}) => {
  const { database } = requireAdmin();
  const start = input?.startDate ? new Date(input.startDate) : undefined;
  const end = input?.endDate ? new Date(input.endDate) : undefined;
  const { rows } = await listLedgerRows(database, {
    start: start && !Number.isNaN(start.getTime()) ? start : undefined,
    end: end && !Number.isNaN(end.getTime()) ? end : undefined,
    query: input?.query,
    page: 1,
    pageSize: 50_000,
  });
  return { csv: ledgerToCsv(rows), rowCount: rows.length };
});

export const onExportMonthlyAccountingPack = telefuncAction(async (input: { yearMonth: string }) => {
  const { database } = requireAdmin();
  const yearMonth = input?.yearMonth?.trim();
  if (!yearMonth || !/^\\d{4}-(0[1-9]|1[0-2])$/.test(yearMonth)) appError("DATE_INVALID");
  const pack = await buildMonthlyExportPack(database, yearMonth);
  const totalBytes = pack.files.reduce((sum, file) => sum + new TextEncoder().encode(file.content).byteLength, 0);
  if (totalBytes > 20 * 1024 * 1024) appError("EXPORT_TOO_LARGE");
  return pack;
});

export const onListAuditLog = telefuncAction(async (input?: {
  entityType?: string;
  page?: number;
  pageSize?: number;
}) => {
  const { db } = requireAdmin();
  const page = Math.max(1, input?.page ?? 1);
  const pageSize = Math.min(100, Math.max(10, input?.pageSize ?? 30));
  const conditions = [];
  if (input?.entityType) conditions.push(eq(auditLog.entityType, input.entityType));
  const where = conditions.length ? and(...conditions) : undefined;
  const items = await db
    .select()
    .from(auditLog)
    .where(where)
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  return { items, page, pageSize };
});

export const onSearchManualBankOrderSkus = telefuncAction(async (input: { query?: string; limit?: number } = {}) => {
  const { db } = await requireAdminSecure();
  if (input.query !== undefined && typeof input.query !== "string") appError("ORDER_INPUT_INVALID");
  if (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit < 1)) appError("ORDER_INPUT_INVALID");
  const query = input.query?.trim().slice(0, 120) ?? "";
  const conditions = [
    eq(productSku.status, "ACTIVE"),
    eq(productV2.status, "ACTIVE"),
  ];
  if (query) {
    const matches = [
      like(productV2.name, `%${query}%`),
      like(productSku.name, `%${query}%`),
    ];
    if (/^\d+$/.test(query)) {
      const id = Number(query);
      if (Number.isSafeInteger(id) && id > 0) matches.push(eq(productSku.id, id));
    }
    conditions.push(or(...matches)!);
  }
  const items = await db.select({
    id: productSku.id,
    productName: productV2.name,
    skuName: productSku.name,
    price: productSku.price,
    minBuy: productSku.minBuy,
    maxBuy: productSku.maxBuy,
    fulfillmentSource: productSku.fulfillmentSource,
    deliveryType: productSku.deliveryType,
  }).from(productSku)
    .innerJoin(productV2, eq(productV2.id, productSku.productId))
    .where(and(...conditions))
    .orderBy(asc(productV2.name), asc(productSku.sort), asc(productSku.id))
    .limit(Math.min(100, input.limit ?? 50));
  const supplierSkuIds = items
    .filter((item) => item.fulfillmentSource === "SUPPLIER")
    .map((item) => item.id);
  if (!supplierSkuIds.length) return { items };
  const bindings = await db.select({ productSkuId: supplierBinding.productSkuId })
    .from(supplierBinding)
    .where(and(
      inArray(supplierBinding.productSkuId, supplierSkuIds),
      eq(supplierBinding.enabled, true),
    ));
  const enabledSupplierSkuIds = new Set(bindings.map((binding) => binding.productSkuId));
  return {
    items: items.filter((item) => item.fulfillmentSource !== "SUPPLIER" || enabledSupplierSkuIds.has(item.id)),
  };
});

export const onGetManualBankOrderBuyerFields = telefuncAction(async (input: { productSkuId: number }) => {
  const { db } = await requireAdminSecure();
  if (!Number.isInteger(input?.productSkuId) || input.productSkuId <= 0) appError("PRODUCT_SKU_NOT_FOUND");
  const [record] = await db.select({
    productName: productV2.name,
    skuName: productSku.name,
    fulfillmentSource: productSku.fulfillmentSource,
    skuBuyerFormJson: productSku.buyerFormJson,
    productBuyerFormJson: productV2.buyerFormJson,
  }).from(productSku)
    .innerJoin(productV2, eq(productV2.id, productSku.productId))
    .where(and(eq(productSku.id, input.productSkuId), eq(productSku.status, "ACTIVE"), eq(productV2.status, "ACTIVE")))
    .limit(1);
  if (!record) appError("PRODUCT_SKU_NOT_AVAILABLE");
  if (record.fulfillmentSource === "SUPPLIER") {
    const [binding] = await db.select({ id: supplierBinding.id }).from(supplierBinding)
      .where(and(eq(supplierBinding.productSkuId, input.productSkuId), eq(supplierBinding.enabled, true)))
      .limit(1);
    if (!binding) appError("SUPPLIER_BINDING_NOT_FOUND");
  }
  const buyerFormJson = resolveSupplierBuyerFormJson(record.skuBuyerFormJson, record.productBuyerFormJson);
  return {
    productName: record.productName,
    skuName: record.skuName,
    fulfillmentSource: record.fulfillmentSource ?? "LOCAL",
    fields: parseBuyerFormJson(buyerFormJson).fields,
  };
});
export const onCreateManualBankOrder = telefuncAction(async (input: {
  productSkuId: number;
  quantity: number;
  contactEmail?: string;
  amountCents?: number;
  currency?: string | null;
  buyerNote?: string;
  validateFields?: Record<string, string>;
  skipValidate?: boolean;
  customerIpCountry?: string | null;
  cardIssuingCountry?: string | null;
  bankAccountId?: string | null;
  fulfillmentMode?: "AUTO" | "MANUAL";
}) => {
  const { database, db, user, runtime } = await requireAdminSecure();
  if (!input?.productSkuId || !Number.isSafeInteger(input.quantity) || input.quantity < 1) appError("ORDER_INPUT_INVALID");
  const fulfillmentMode = input.fulfillmentMode ?? "AUTO";
  if (fulfillmentMode !== "AUTO" && fulfillmentMode !== "MANUAL") appError("ORDER_INPUT_INVALID");
  const bankAccountId = input.bankAccountId?.trim() || "";
  if (!bankAccountId) appError("ACCOUNT_DIRECT_DEPOSIT_BANK_REQUIRED");
  if (bankAccountId) {
    const [bank] = await db.select({
      accountId: acctAccount.accountId,
      accountType: acctAccount.accountType,
      isActive: acctAccount.isActive,
    }).from(acctAccount).where(eq(acctAccount.accountId, bankAccountId)).limit(1);
    if (!bank || bank.accountType !== "BANK" || !bank.isActive) appError("ACCOUNT_DIRECT_DEPOSIT_BANK_INVALID");
  }
  const email = normalizeAdminContactEmail(input.contactEmail);
  const [sku] = await db
    .select({
      id: productSku.id,
      productId: productSku.productId,
      name: productSku.name,
      price: productSku.price,
      minBuy: productSku.minBuy,
      maxBuy: productSku.maxBuy,
      deliveryType: productSku.deliveryType,
      fulfillmentSource: productSku.fulfillmentSource,
      fixedDeliveryContent: productSku.fixedDeliveryContent,
      productName: productV2.name,
      taxCategory: productV2.taxCategory,
      skuBuyerFormJson: productSku.buyerFormJson,
      productBuyerFormJson: productV2.buyerFormJson,
    })
    .from(productSku)
    .innerJoin(productV2, eq(productV2.id, productSku.productId))
    .where(and(eq(productSku.id, input.productSkuId), eq(productSku.status, "ACTIVE"), eq(productV2.status, "ACTIVE")))
    .limit(1);
  if (!sku) appError("PRODUCT_SKU_NOT_AVAILABLE");
  if ((sku.fulfillmentSource ?? "LOCAL") === "SUPPLIER") {
    const [binding] = await db.select({ id: supplierBinding.id }).from(supplierBinding)
      .where(and(eq(supplierBinding.productSkuId, sku.id), eq(supplierBinding.enabled, true)))
      .limit(1);
    if (!binding) appError("SUPPLIER_BINDING_NOT_FOUND");
  }
  if (!isManualBankOrderQuantityAllowed({
    quantity: input.quantity,
    minBuy: sku.minBuy,
    maxBuy: sku.maxBuy,
    fulfillmentMode,
  })) appError("PRODUCT_QUANTITY_INVALID");
  const buyerFormJson = resolveSupplierBuyerFormJson(sku.skuBuyerFormJson, sku.productBuyerFormJson);
  const buyerFormDefinition = parseBuyerFormJson(buyerFormJson);
  let buyerFormValues: Record<string, string>;
  try {
    buyerFormValues = validateBuyerFormValues(buyerFormDefinition, input.validateFields ?? {});
  } catch {
    appError("BUYER_FORM_REQUIRED");
  }
  if (fulfillmentMode === "AUTO" && (sku.fulfillmentSource ?? "LOCAL") === "SUPPLIER" && input.skipValidate !== true) {
    await assertAdminSupplierValidate(database, sku.id, buyerFormValues);
  }
  const unitPrice = sku.price;
  const quantity = input.quantity;
  const amount = input.amountCents ?? unitPrice * quantity;
  if (!Number.isSafeInteger(amount) || amount < 1) appError("ORDER_AMOUNT_INVALID");
  const orderCurrency = (input.currency || "MYR").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3) || "MYR";
  const orderNo = await generateOrderNo(database);
  const now = new Date();
  const productTaxCategory =
    sku.taxCategory === "Digital_Service" ? "Digital_Service" : "Digital_Goods";
  const ipCountry = (input.customerIpCountry || "MY").toUpperCase().slice(0, 2);
  const cardCountry = input.cardIssuingCountry
    ? String(input.cardIssuingCountry).toUpperCase().slice(0, 2)
    : null;
  const [created] = await db
    .insert(order)
    .values({
      orderNo,
      ownerUserId: user.id,
      productId: sku.productId,
      productSkuId: sku.id,
      productNameSnapshot: sku.productName,
      productSkuNameSnapshot: sku.name,
      unitPrice,
      currency: orderCurrency,
      quantity,
      amount,
      contactType: "EMAIL",
      contactValue: email,
      contactEmailNormalized: email,
      buyerNote: input.buyerNote ?? null,
      buyerFormValuesJson: Object.keys(buyerFormValues).length ? JSON.stringify(buyerFormValues) : null,
      paymentProvider: "MANUAL_BANK",
      paymentChannel: "DIRECT_TRANSFER",
      depositBankAccountId: bankAccountId || null,
      paymentMethodKind: "DIRECT_TRANSFER",
      paymentFeeCents: 0,
      fulfillmentModeSnapshot: fulfillmentMode,
      manualFulfillmentNote: fulfillmentMode === "MANUAL" ? "Awaiting manual fulfilment via reseller portal." : null,
      fulfillmentSourceSnapshot: sku.fulfillmentSource ?? "LOCAL",
      deliveryTypeSnapshot: sku.deliveryType,
      fixedDeliveryContentSnapshot: sku.fixedDeliveryContent,
      status: "PAID",
      paymentStatus: "PAID",
      deliveryStatus: "NOT_DELIVERED",
      paidAt: now,
      productTaxCategory,
      customerIpCountry: ipCountry,
      cardIssuingCountry: cardCountry,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!created) appError("ORDER_CREATE_FAILED");
  let invoiceNo: string | null = null;
  try {
    invoiceNo = await ensureOrderInvoiceSnapshot(database, created.id);
  } catch (cause) {
    console.error("manual-order-invoice-number", {
      orderId: created.id,
      error: cause instanceof Error ? cause.message : String(cause),
    });
  }
  await writeAuditLog(database, {
    actorUserId: user.id,
    action: "MANUAL_BANK_ORDER_CREATED",
    entityType: "order",
    entityId: String(created.id),
    after: { orderNo, invoiceNo, amount, email, productTaxCategory, ipCountry, depositBankAccountId: bankAccountId || null, fulfillmentMode },
  });
  try {
    await recordAcctSaleFromPaidOrder(database, created.id);
  } catch (e) {
    console.error("manual-bank-acct-sale", e);
  }
  try {
    await applyTaxNexusToPaidOrder(database, created.id, { ipCountry, cardCountry });
  } catch (e) {
    console.error("tax-nexus-manual", e);
  }
  try {
    await applyProductTaxCategoryToPaidOrder(database, created.id, { ipCountry, cardCountry });
  } catch (e) {
    console.error("tax-category-manual", e);
  }
  let supplierFulfillmentException = false;
  try {
    if (fulfillmentMode === "MANUAL") {
      await writeAuditLog(database, {
        actorUserId: user.id,
        action: "MANUAL_BANK_ORDER_AWAITING_MANUAL_FULFILMENT",
        entityType: "order",
        entityId: String(created.id),
        note: "Automatic supplier fulfilment was skipped; operator will fulfil via reseller portal.",
      });
    } else if ((sku.fulfillmentSource ?? "LOCAL") === "SUPPLIER") {
      const supplierTask = await createSupplierOrder(database, created.id);
      if (supplierTask?.id) {
        await processSupplierOrder(database, supplierTask.id, runtime);
      } else {
        supplierFulfillmentException = true;
        await db.update(order).set({
          status: "CLOSED",
          deliveryStatus: "FAILED",
          updatedAt: new Date(),
        }).where(and(eq(order.id, created.id), eq(order.paymentStatus, "PAID")));
        await writeAuditLog(database, {
          actorUserId: user.id,
          action: "MANUAL_BANK_ORDER_SUPPLIER_BINDING_MISSING",
          entityType: "order",
          entityId: String(created.id),
          note: "Supplier order could not be queued because its binding was disabled or missing.",
        });
        await enqueueOrderEvent(database, {
          eventKey: `manual-bank-supplier-binding-missing:${created.id}`,
          orderId: created.id,
          scene: "PAYMENT_EXCEPTION",
          errorMessage: "Supplier binding disabled or missing after manual order creation.",
        });
      }
    } else {
      await deliverPaidOrder(database, created.id);
    }
  } catch (cause) {
    console.error("manual bank fulfill", cause);
  }
  try {
    if (!supplierFulfillmentException) {
      await enqueueOrderEvent(database, {
        eventKey: `manual-bank-order-paid:${created.id}`,
        orderId: created.id,
        scene: "ORDER_PAID",
      });
    }
    await notifyOrderEmailEvents(database, runtime);
  } catch {
    /* non-fatal */
  }
  return { orderId: created.id, orderNo: created.orderNo, invoiceNo };
});

export const onRecordSupplierTopup = telefuncAction(async (input: {
  entryDate?: string;
  amountMyr: number;
  invoiceRef: string;
  supplierKey?: string;
  description?: string;
  processingFeeMyr?: number;
  paymentChannel?: string;
  fundedBy?: "company" | "owner" | "owner-clearing" | "owner-capital";
  bankAccountId?: string;
}) => {
  const { database, user } = await requireAdminSecure();
  if (!input?.invoiceRef?.trim()) appError("VALIDATION_FAILED");
  if (!Number.isFinite(input.amountMyr) || input.amountMyr <= 0) appError("VALIDATION_FAILED");
  const supplierKey = (input.supplierKey || "moogold").trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,40}$/.test(supplierKey)) appError("VALIDATION_FAILED");
  if (input.fundedBy !== undefined && !["company", "owner", "owner-clearing", "owner-capital"].includes(input.fundedBy)) {
    appError("VALIDATION_FAILED");
  }
  const fundedBy = input.fundedBy ?? "company";
  if (fundedBy === "company" && !input.bankAccountId?.trim()) appError("VALIDATION_FAILED");
  if (fundedBy !== "company" && input.bankAccountId?.trim()) appError("VALIDATION_FAILED");
  const fee = Number(input.processingFeeMyr) || 0;
  if (fee < 0) appError("VALIDATION_FAILED");
  const entryDate = input.entryDate ? new Date(input.entryDate) : new Date();
  if (Number.isNaN(entryDate.getTime())) appError("DATE_INVALID");
  const topupInput = {
    entryDate,
    amountMyr: input.amountMyr,
    invoiceRef: input.invoiceRef.trim(),
    supplierKey,
    description: input.description,
    processingFeeMyr: fee > 0 ? fee : undefined,
    paymentChannel: input.paymentChannel?.trim() || undefined,
    createdBy: user.id,
  };
  const result = fundedBy === "owner-clearing"
    ? await recordPrepaymentTopupFromOwnerClearing(database, topupInput)
    : await recordPrepaymentTopup(database, {
      ...topupInput,
      fundedBy,
      bankAccountId: input.bankAccountId,
    });
  await writeAuditLog(database, {
    actorUserId: user.id,
    action: "SUPPLIER_PREPAYMENT_TOPUP",
    entityType: "acctGeneralLedger",
    entityId: result.entryId,
    after: result,
  });
  return result;
});

export const onRecordSupplierWalletRefund = telefuncAction(async (input: {
  entryDate?: string;
  amountMyr: number;
  supplierKey?: string;
  refundRef?: string;
  description?: string;
}) => {
  const { database, user } = await requireAdminSecure();
  if (!Number.isFinite(input?.amountMyr) || input.amountMyr <= 0) appError("VALIDATION_FAILED");
  const supplierKey = (input.supplierKey || "moogold").trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,40}$/.test(supplierKey)) appError("VALIDATION_FAILED");
  if ((input.refundRef?.length ?? 0) > 160 || (input.description?.length ?? 0) > 400) {
    appError("VALIDATION_FAILED");
  }
  const entryDate = input.entryDate ? new Date(input.entryDate) : new Date();
  if (Number.isNaN(entryDate.getTime())) appError("DATE_INVALID");
  const result = await recordSupplierWalletRefund(database, {
    entryDate,
    amountMyr: input.amountMyr,
    supplierKey,
    refundRef: input.refundRef?.trim() || undefined,
    description: input.description?.trim() || undefined,
    createdBy: user.id,
  });
  await writeAuditLog(database, {
    actorUserId: user.id,
    action: "SUPPLIER_PREPAYMENT_REFUND",
    entityType: "acctGeneralLedger",
    entityId: result.entryId,
    after: result,
  });
  return result;
});

export const onRecordSupplierPlatformFee = telefuncAction(async (input: {
  entryDate?: string;
  amountMyr: number;
  supplierKey?: string;
  description?: string;
}) => {
  const { database, user } = await requireAdminSecure();
  if (!Number.isFinite(input.amountMyr) || input.amountMyr === 0) appError("VALIDATION_FAILED");
  const entryDate = input.entryDate ? new Date(input.entryDate) : new Date();
  if (Number.isNaN(entryDate.getTime())) appError("DATE_INVALID");
  return recordPlatformFeeFromWallet(database, {
    entryDate,
    amountMyr: input.amountMyr,
    supplierKey: (input.supplierKey || "moogold").trim(),
    description: input.description,
    createdBy: user.id,
  });
});

export const onGetSupplierWalletStatement = telefuncAction(async (input: {
  yearMonth: string;
  supplierKey?: string;
  openingBalanceMyr?: number;
}) => {
  const { database } = requireAdmin();
  if (!input?.yearMonth || !/^\d{4}-\d{2}$/.test(input.yearMonth.trim())) appError("DATE_INVALID");
  const supplierKey = (input.supplierKey || "moogold").trim();
  const opening =
    input.openingBalanceMyr === undefined || input.openingBalanceMyr === null
      ? undefined
      : Number(input.openingBalanceMyr);
  if (opening !== undefined && !Number.isFinite(opening)) appError("VALIDATION_FAILED");
  const stmt = await buildStatementWithOpening(database, input.yearMonth.trim(), supplierKey, opening);
  return { ...stmt, text: formatWalletStatementText(stmt) };
});

export const onExportSupplierCogsCsv = telefuncAction(async (input: { yearMonth: string }) => {
  const { database } = requireAdmin();
  if (!input?.yearMonth || !/^\d{4}-\d{2}$/.test(input.yearMonth.trim())) appError("DATE_INVALID");
  const csv = await exportMonthlySupplierCogsCsv(database, input.yearMonth.trim());
  return { yearMonth: input.yearMonth.trim(), csv };
});
