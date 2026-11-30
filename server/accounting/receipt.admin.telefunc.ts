import { desc, eq } from "drizzle-orm";
import { telefuncAction } from "@/server/telefunc-action";
import { acctReceipt, acctReceiptProfile } from "@/database/drizzle/schema-accounting";
import { appError } from "@/lib/app-error";
import { requireAdminSecure } from "@/server/telefunc-context";
import { assertStepUp } from "@/server/security/step-up";
import { writeAuditLog } from "./audit";

export const onGetReceiptProfile = telefuncAction(async () => {
  const { db } = await requireAdminSecure();
  const [profile] = await db.select().from(acctReceiptProfile).where(eq(acctReceiptProfile.id, 1)).limit(1);
  return { profile: profile ?? null };
});

export const onSaveReceiptProfile = telefuncAction(async (input: {
  businessName: string;
  registrationNo?: string;
  tin?: string;
  businessAddress?: string;
  businessEmail?: string;
  businessPhone?: string;
  sstRegistrationNo?: string;
}) => {
  const { database, db, adminUserId } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  const businessName = input.businessName?.trim();
  if (!businessName || businessName.length > 200) appError("RECEIPT_BUSINESS_NAME_REQUIRED");
  const values = {
    businessName,
    registrationNo: input.registrationNo?.trim().slice(0, 80) || null,
    tin: input.tin?.trim().slice(0, 80) || null,
    businessAddress: input.businessAddress?.trim().slice(0, 1000) || null,
    businessEmail: input.businessEmail?.trim().slice(0, 200) || null,
    businessPhone: input.businessPhone?.trim().slice(0, 80) || null,
    sstRegistrationNo: input.sstRegistrationNo?.trim().slice(0, 80) || null,
    updatedAt: new Date(),
    updatedBy: adminUserId,
  };
  const [before] = await db.select().from(acctReceiptProfile).where(eq(acctReceiptProfile.id, 1)).limit(1);
  await db.insert(acctReceiptProfile).values({ id: 1, ...values }).onConflictDoUpdate({
    target: acctReceiptProfile.id,
    set: values,
  });
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "RECEIPT_PROFILE_UPDATE",
    entityType: "acctReceiptProfile",
    entityId: "1",
    before,
    after: values,
  });
  return { ok: true };
});


export const onListReceiptRecords = telefuncAction(async () => {
  const { db } = await requireAdminSecure();
  const items = await db.select({
    receiptId: acctReceipt.receiptId,
    receiptNo: acctReceipt.receiptNo,
    orderId: acctReceipt.orderId,
    issuedAt: acctReceipt.issuedAt,
    amountMinor: acctReceipt.amountMinor,
    currency: acctReceipt.currency,
    paymentMethod: acctReceipt.paymentMethod,
    paymentReference: acctReceipt.paymentReference,
    bankTransferReference: acctReceipt.bankTransferReference,
    status: acctReceipt.status,
  }).from(acctReceipt).orderBy(desc(acctReceipt.issuedAt)).limit(50);
  return { items };
});

export const onUpdateReceiptBankReference = telefuncAction(async (input: {
  receiptId: string;
  bankTransferReference: string;
}) => {
  const { database, db, adminUserId } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  const receiptId = input.receiptId?.trim();
  const reference = input.bankTransferReference?.trim();
  if (!receiptId || !reference || reference.length > 200) appError("RECEIPT_REFERENCE_INVALID");
  const [before] = await db.select().from(acctReceipt).where(eq(acctReceipt.receiptId, receiptId)).limit(1);
  if (!before) appError("RECEIPT_NOT_FOUND");
  await db.update(acctReceipt).set({ bankTransferReference: reference })
    .where(eq(acctReceipt.receiptId, receiptId));
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "RECEIPT_BANK_REFERENCE_UPDATE",
    entityType: "acctReceipt",
    entityId: receiptId,
    before: { bankTransferReference: before.bankTransferReference },
    after: { bankTransferReference: reference },
  });
  return { ok: true };
});
