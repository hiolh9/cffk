import { and, asc, desc, eq, inArray, like, or } from "drizzle-orm";
import { acctAccount, order, productSku, productV2, supplierBinding } from "@/database/drizzle/schema";
import { acctBusinessProfile, acctDocumentArchive, auditLog } from "@/database/drizzle/schema-accounting";
import { appError } from "@/lib/app-error";
import { telefuncAction } from "@/server/telefunc-action";
import { requireAdmin, requireAdminSecure } from "@/server/telefunc-context";
import { createSupplierOrder } from "@/server/supplier/purchase";
import { processSupplierOrder } from "@/server/supplier/process";
import { deliverPaidOrder } from "@/server/order/service";
import { generateOrderNo } from "@/server/order/order-number";
import { enqueueOrderEvent, notifyOrderEmailEvents } from "@/server/email/order-events";
import { writeAuditLog } from "./audit";
import { PaymentFlowService } from "@/server/payment/flow-service";
import { ensureOrderDocuments } from "./documents";
import { buildMonthlyDocumentPack } from "./document-export";
import { ledgerToCsv, listLedgerRows } from "./ledger";
import { normalizeAdminContactEmail, assertAdminSupplierValidate } from "@/server/order/admin-validate";
import {
  recordPrepaymentTopup,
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
  // Manual portal fulfillment must remain selectable even when no API binding exists.
  return { items };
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
  paymentReference?: string | null;
  paymentStatus?: "PAID" | "UNPAID";
  fulfillmentMode?: "AUTOMATIC" | "MANUAL";
}) => {
  const { database, db, user, runtime } = await requireAdminSecure();
  if (!input?.productSkuId || !Number.isSafeInteger(input.quantity) || input.quantity < 1) appError("ORDER_INPUT_INVALID");

  const paymentStatus = input.paymentStatus ?? "PAID";
  const fulfillmentMode = input.fulfillmentMode ?? "AUTOMATIC";
  if (paymentStatus !== "PAID" && paymentStatus !== "UNPAID") appError("ORDER_INPUT_INVALID");
  if (fulfillmentMode !== "AUTOMATIC" && fulfillmentMode !== "MANUAL") appError("ORDER_INPUT_INVALID");
  const isManualPortal = fulfillmentMode === "MANUAL";
  const bankAccountId = input.bankAccountId?.trim() || "";
  const paymentReference = input.paymentReference?.trim() || "";
  if (paymentStatus === "PAID" && !bankAccountId) appError("ACCOUNT_DIRECT_DEPOSIT_BANK_REQUIRED");
  if (paymentStatus === "PAID" && !paymentReference) appError("PAYMENT_REFERENCE_REQUIRED");
  if (bankAccountId) {
    const [bank] = await db.select({
      accountId: acctAccount.accountId,
      accountType: acctAccount.accountType,
      isActive: acctAccount.isActive,
    }).from(acctAccount).where(eq(acctAccount.accountId, bankAccountId)).limit(1);
    if (!bank || bank.accountType !== "BANK" || !bank.isActive) appError("ACCOUNT_DIRECT_DEPOSIT_BANK_INVALID");
  }

  const email = normalizeAdminContactEmail(input.contactEmail);
  const [sku] = await db.select({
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
  }).from(productSku)
    .innerJoin(productV2, eq(productV2.id, productSku.productId))
    .where(and(eq(productSku.id, input.productSkuId), eq(productSku.status, "ACTIVE"), eq(productV2.status, "ACTIVE")))
    .limit(1);
  if (!sku) appError("PRODUCT_SKU_NOT_AVAILABLE");

  // Only the automatic mode depends on a working supplier API binding or supplier-side Validate.
  if (!isManualPortal && (sku.fulfillmentSource ?? "LOCAL") === "SUPPLIER") {
    const [binding] = await db.select({ id: supplierBinding.id }).from(supplierBinding)
      .where(and(eq(supplierBinding.productSkuId, sku.id), eq(supplierBinding.enabled, true))).limit(1);
    if (!binding) appError("SUPPLIER_BINDING_NOT_FOUND");
  }
  if (!Number.isSafeInteger(input.quantity) || input.quantity < sku.minBuy || input.quantity > sku.maxBuy) appError("PRODUCT_QUANTITY_INVALID");

  const buyerFormJson = resolveSupplierBuyerFormJson(sku.skuBuyerFormJson, sku.productBuyerFormJson);
  const buyerFormDefinition = parseBuyerFormJson(buyerFormJson);
  let buyerFormValues: Record<string, string>;
  try {
    buyerFormValues = validateBuyerFormValues(buyerFormDefinition, input.validateFields ?? {});
  } catch {
    appError("BUYER_FORM_REQUIRED");
  }
  if (!isManualPortal && (sku.fulfillmentSource ?? "LOCAL") === "SUPPLIER" && input.skipValidate !== true) {
    await assertAdminSupplierValidate(database, sku.id, buyerFormValues);
  }

  const unitPrice = sku.price;
  const quantity = input.quantity;
  const amount = input.amountCents ?? unitPrice * quantity;
  if (!Number.isSafeInteger(amount) || amount < 1) appError("ORDER_AMOUNT_INVALID");
  const orderCurrency = (input.currency || "MYR").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3) || "MYR";
  const orderNo = await generateOrderNo(database);
  const now = new Date();
  const productTaxCategory = sku.taxCategory === "Digital_Service" ? "Digital_Service" : "Digital_Goods";
  const ipCountry = (input.customerIpCountry || "MY").toUpperCase().slice(0, 2);
  const cardCountry = input.cardIssuingCountry ? String(input.cardIssuingCountry).toUpperCase().slice(0, 2) : null;
  const [created] = await db.insert(order).values({
    orderNo,
    orderOrigin: "MANUAL_ADMIN",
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
    depositBankAccountId: paymentStatus === "PAID" ? bankAccountId : null,
    paymentMethodKind: "DIRECT_TRANSFER",
    paymentReference: paymentStatus === "PAID" ? paymentReference.slice(0, 160) : null,
    paymentFeeCents: 0,
    fulfillmentSourceSnapshot: isManualPortal ? "LOCAL" : (sku.fulfillmentSource ?? "LOCAL"),
    deliveryTypeSnapshot: isManualPortal ? "MANUAL" : sku.deliveryType,
    fixedDeliveryContentSnapshot: isManualPortal ? null : sku.fixedDeliveryContent,
    status: "PENDING",
    paymentStatus: "UNPAID",
    deliveryStatus: "NOT_DELIVERED",
    paidAt: null,
    productTaxCategory,
    customerIpCountry: ipCountry,
    cardIssuingCountry: cardCountry,
    createdAt: now,
    updatedAt: now,
  }).returning();
  if (!created) appError("ORDER_CREATE_FAILED");

  await writeAuditLog(database, {
    actorUserId: user.id,
    action: "MANUAL_ADMIN_ORDER_CREATED",
    entityType: "order",
    entityId: String(created.id),
    after: {
      orderNo, amount, email, productTaxCategory, ipCountry, bankAccountId: paymentStatus === "PAID" ? bankAccountId : null,
      paymentStatus, fulfillmentMode, supplierApiDisabled: isManualPortal,
    },
  });

  if (paymentStatus === "UNPAID") {
    return { orderId: created.id, orderNo: created.orderNo, invoiceNo: null, receiptNo: null, paymentStatus: "UNPAID" as const, fulfillmentMode };
  }

  const paymentResult = await new PaymentFlowService(database, runtime).confirm(created.orderNo, "ADMIN_MANUAL");
  if (paymentResult.outcome === "NOT_PAYABLE" || paymentResult.outcome === "PAYMENT_EXCEPTION") {
    appError("MANUAL_ORDER_PAYMENT_CONFIRM_FAILED");
  }
  const documentResult = await ensureOrderDocuments(database, created.id);
  try {
    await notifyOrderEmailEvents(database, runtime);
  } catch (cause) {
    console.error("manual-order-payment-notification", cause);
  }
  try {
    await applyTaxNexusToPaidOrder(database, created.id, { ipCountry, cardCountry });
    await applyProductTaxCategoryToPaidOrder(database, created.id, { ipCountry, cardCountry });
  } catch (cause) {
    console.error("manual-order-tax-update", cause);
  }
  return {
    orderId: created.id,
    orderNo: created.orderNo,
    invoiceNo: documentResult.invoiceNo,
    receiptNo: documentResult.receiptNo,
    paymentStatus: "PAID" as const,
    fulfillmentMode,
    fulfillmentOutcome: paymentResult.outcome,
  };
});

export const onRecordManualBankOrderPayment = telefuncAction(async (input: {
  orderId: number;
  bankAccountId: string;
  paymentReference: string;
  paidAt?: string;
}) => {
  const { database, db, user, runtime } = await requireAdminSecure();
  if (!Number.isInteger(input?.orderId) || input.orderId <= 0) appError("ORDER_ID_INVALID");
  const bankAccountId = input.bankAccountId?.trim() || "";
  const paymentReference = input.paymentReference?.trim() || "";
  if (!bankAccountId || !paymentReference || paymentReference.length > 160) appError("PAYMENT_REFERENCE_REQUIRED");
  const [bank] = await db.select({ accountId: acctAccount.accountId, accountType: acctAccount.accountType, isActive: acctAccount.isActive })
    .from(acctAccount).where(eq(acctAccount.accountId, bankAccountId)).limit(1);
  if (!bank || bank.accountType !== "BANK" || !bank.isActive) appError("ACCOUNT_DIRECT_DEPOSIT_BANK_INVALID");

  const paidAt = input.paidAt ? new Date(input.paidAt) : new Date();
  if (Number.isNaN(paidAt.getTime())) appError("DATE_INVALID");
  const [record] = await db.select({
    id: order.id, orderNo: order.orderNo, orderOrigin: order.orderOrigin, paymentStatus: order.paymentStatus,
  }).from(order).where(eq(order.id, input.orderId)).limit(1);
  if (!record || record.orderOrigin !== "MANUAL_ADMIN") appError("ORDER_NOT_FOUND");
  if (record.paymentStatus === "PAID") appError("ORDER_ALREADY_PAID");
  const [updated] = await db.update(order).set({
    depositBankAccountId: bankAccountId,
    paymentReference,
    paymentProvider: "MANUAL_BANK",
    paymentChannel: "DIRECT_TRANSFER",
    paymentMethodKind: "DIRECT_TRANSFER",
    paidAt,
    updatedAt: new Date(),
  }).where(and(eq(order.id, input.orderId), eq(order.orderOrigin, "MANUAL_ADMIN"), eq(order.paymentStatus, "UNPAID")))
    .returning({ id: order.id });
  if (!updated) appError("ORDER_ALREADY_PAID");

  const result = await new PaymentFlowService(database, runtime).confirm(record.orderNo, "ADMIN_MANUAL");
  if (result.outcome === "NOT_PAYABLE" || result.outcome === "PAYMENT_EXCEPTION") appError("MANUAL_ORDER_PAYMENT_CONFIRM_FAILED");
  const documents = await ensureOrderDocuments(database, input.orderId);
  await writeAuditLog(database, {
    actorUserId: user.id,
    action: "MANUAL_ADMIN_ORDER_PAYMENT_RECORDED",
    entityType: "order",
    entityId: String(input.orderId),
    after: { bankAccountId, paymentReference, paidAt, invoiceNo: documents.invoiceNo, receiptNo: documents.receiptNo },
  });
  await notifyOrderEmailEvents(database, runtime);
  return { ok: true as const, invoiceNo: documents.invoiceNo, receiptNo: documents.receiptNo, outcome: result.outcome };
});

export const onGetAcctBusinessProfile = telefuncAction(async () => {
  const { db } = requireAdmin();
  const [profile] = await db.select().from(acctBusinessProfile).where(eq(acctBusinessProfile.id, 1)).limit(1);
  return { profile: profile ?? null };
});

export const onUpdateAcctBusinessProfile = telefuncAction(async (input: {
  businessName: string;
  registrationNumber?: string;
  tin?: string;
  sstRegistrationNumber?: string;
  businessAddress?: string;
  businessEmail?: string;
  businessPhone?: string;
  website?: string;
}) => {
  const { db, database, adminUserId } = await requireAdminSecure();
  const values = {
    businessName: String(input.businessName ?? "").trim().slice(0, 160),
    registrationNumber: String(input.registrationNumber ?? "").trim().slice(0, 80) || null,
    tin: String(input.tin ?? "").trim().slice(0, 80) || null,
    sstRegistrationNumber: String(input.sstRegistrationNumber ?? "").trim().slice(0, 80) || null,
    businessAddress: String(input.businessAddress ?? "").trim().slice(0, 1000) || null,
    businessEmail: String(input.businessEmail ?? "").trim().slice(0, 160) || null,
    businessPhone: String(input.businessPhone ?? "").trim().slice(0, 80) || null,
    website: String(input.website ?? "").trim().slice(0, 240) || null,
  };
  if (!values.businessName) appError("BUSINESS_PROFILE_NAME_REQUIRED");
  if (values.businessEmail && !/^\\S+@\\S+\\.\\S+$/.test(values.businessEmail)) appError("BUSINESS_PROFILE_EMAIL_INVALID");
  const now = new Date();
  await db.insert(acctBusinessProfile).values({
    id: 1,
    ...values,
    updatedAt: now,
    updatedBy: adminUserId,
  }).onConflictDoUpdate({
    target: acctBusinessProfile.id,
    set: { ...values, updatedAt: now, updatedBy: adminUserId },
  });
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "ACCT_BUSINESS_PROFILE_UPDATE",
    entityType: "acctBusinessProfile",
    entityId: "1",
    after: values,
  });
  return { ok: true as const };
});

export const onExportAccountingDocumentPack = telefuncAction(async (input: { yearMonth: string }) => {
  const { database, runtime, adminUserId, db } = await requireAdminSecure();
  if (!input?.yearMonth || !/^\\d{4}-(0[1-9]|1[0-2])$/.test(input.yearMonth.trim())) appError("DATE_INVALID");
  const yearMonth = input.yearMonth.trim();
  const pack = await buildMonthlyDocumentPack(database, yearMonth);
  const bucket = runtime.R2 as R2Bucket | undefined;
  let jsonObjectKey: string | null = null;
  let csvObjectKey: string | null = null;
  let htmlObjectKey: string | null = null;
  if (bucket) {
    jsonObjectKey = `accounting/documents/${yearMonth}/documents.json`;
    csvObjectKey = `accounting/documents/${yearMonth}/documents.csv`;
    htmlObjectKey = `accounting/documents/${yearMonth}/print-pack.html`;
    await Promise.all([
      bucket.put(jsonObjectKey, pack.json, { httpMetadata: { contentType: "application/json; charset=utf-8" } }),
      bucket.put(csvObjectKey, pack.csv, { httpMetadata: { contentType: "text/csv; charset=utf-8" } }),
      bucket.put(htmlObjectKey, pack.printHtml, { httpMetadata: { contentType: "text/html; charset=utf-8" } }),
    ]);
  }
  await db.insert(acctDocumentArchive).values({
    period: yearMonth,
    rowCount: pack.rowCount,
    jsonObjectKey,
    csvObjectKey,
    htmlObjectKey,
    createdAt: new Date(),
  }).onConflictDoUpdate({
    target: acctDocumentArchive.period,
    set: { rowCount: pack.rowCount, jsonObjectKey, csvObjectKey, htmlObjectKey, createdAt: new Date() },
  });
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "ACCT_DOCUMENT_MONTHLY_EXPORT",
    entityType: "acctDocumentArchive",
    entityId: yearMonth,
    after: { rowCount: pack.rowCount, archivedToR2: Boolean(bucket), jsonObjectKey, csvObjectKey, htmlObjectKey },
  });
  return { ...pack, archivedToR2: Boolean(bucket) };
});

export const onRecordSupplierTopup = telefuncAction(async (input: {
  entryDate?: string;
  amountMyr: number;
  invoiceRef: string;
  supplierKey?: string;
  description?: string;
  processingFeeMyr?: number;
  paymentChannel?: string;
  fundedBy?: "company" | "owner";
}) => {
  const { database, user } = await requireAdminSecure();
  if (!input?.invoiceRef?.trim()) appError("VALIDATION_FAILED");
  if (!Number.isFinite(input.amountMyr) || input.amountMyr <= 0) appError("VALIDATION_FAILED");
  const supplierKey = (input.supplierKey || "moogold").trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,40}$/.test(supplierKey)) appError("VALIDATION_FAILED");
  if (input.fundedBy !== undefined && input.fundedBy !== "company" && input.fundedBy !== "owner") {
    appError("VALIDATION_FAILED");
  }
  const fee = Number(input.processingFeeMyr) || 0;
  if (fee < 0) appError("VALIDATION_FAILED");
  const entryDate = input.entryDate ? new Date(input.entryDate) : new Date();
  if (Number.isNaN(entryDate.getTime())) appError("DATE_INVALID");
  const result = await recordPrepaymentTopup(database, {
    entryDate,
    amountMyr: input.amountMyr,
    invoiceRef: input.invoiceRef.trim(),
    supplierKey,
    description: input.description,
    processingFeeMyr: fee > 0 ? fee : undefined,
    paymentChannel: input.paymentChannel?.trim() || undefined,
    fundedBy: input.fundedBy ?? "company",
    createdBy: user.id,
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
