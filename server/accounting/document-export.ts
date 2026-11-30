import { and, gte, lt } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { acctDocument } from "@/database/drizzle/schema-accounting";

function monthBounds(yearMonth: string) {
  if (!/^\\d{4}-(0[1-9]|1[0-2])$/.test(yearMonth)) throw new Error("YEAR_MONTH_INVALID");
  const from = new Date(`${yearMonth}-01T00:00:00+08:00`);
  const [year, month] = yearMonth.split("-").map(Number);
  const to = new Date(new Date(`${year}-${String(month).padStart(2, "0")}-01T00:00:00+08:00`).getTime());
  to.setUTCMonth(to.getUTCMonth() + 1);
  return { from, to };
}

function csv(value: unknown) {
  const text = value == null ? "" : value instanceof Date ? value.toISOString() : String(value);
  return /[",\\n\\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function escapeHtml(value: unknown) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char] || char);
}

function money(minor: number, currency: string) {
  const decimals = currency === "JPY" ? 0 : 2;
  const divisor = decimals === 0 ? 1 : 100;
  return new Intl.NumberFormat("en-MY", {
    style: "currency", currency, minimumFractionDigits: decimals, maximumFractionDigits: decimals,
  }).format(minor / divisor);
}

export async function buildMonthlyDocumentPack(database: D1Database, yearMonth: string) {
  const { from, to } = monthBounds(yearMonth);
  const db = createDrizzleDb(database);
  const rows = await db.select().from(acctDocument)
    .where(and(gte(acctDocument.issuedAt, from), lt(acctDocument.issuedAt, to)))
    .orderBy(acctDocument.issuedAt, acctDocument.documentNo);

  const documents = rows.map((row) => ({
    ...row,
    content: JSON.parse(row.contentJson) as Record<string, unknown>,
  }));
  const json = JSON.stringify({
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    period: yearMonth,
    documentCount: documents.length,
    documents,
  }, null, 2);

  const headers = [
    "Document_Type", "Document_No", "Order_No", "Issued_At", "Currency",
    "Total_Amount_Minor", "Payment_Reference", "Status",
  ];
  const csvRows = rows.map((row) => [
    row.documentType, row.documentNo, row.orderNo, row.issuedAt.toISOString(),
    row.currency, row.totalAmountMinor, row.paymentReference, row.status,
  ]);
  const csvText = [headers.join(","), ...csvRows.map((row) => row.map(csv).join(","))].join("\n");

  const pages = documents.map(({ documentType, documentNo, content }) => {
    const seller = (content.seller || {}) as Record<string, unknown>;
    const buyer = (content.buyer || {}) as Record<string, unknown>;
    const items = Array.isArray(content.items) ? content.items as Array<Record<string, unknown>> : [];
    const currency = String(content.currency || "MYR");
    const totalMinor = Number(content.totalMinor || 0);
    const itemRows = items.map((item) => `<tr><td>${escapeHtml(item.description)}</td><td>${escapeHtml(item.quantity)}</td><td>${escapeHtml(money(Number(item.unitPriceMinor || 0), currency))}</td><td>${escapeHtml(money(Number(item.lineTotalMinor || 0), currency))}</td></tr>`).join("");
    const registration = seller.registrationNumber ? `<div>Registration No.: ${escapeHtml(seller.registrationNumber)}</div>` : "";
    const tin = seller.tin ? `<div>TIN: ${escapeHtml(seller.tin)}</div>` : "";
    const sst = seller.sstRegistrationNumber ? `<div>SST Registration No.: ${escapeHtml(seller.sstRegistrationNumber)}</div>` : "";
    const address = seller.address ? `<div>${escapeHtml(seller.address)}</div>` : "";
    return `<section class="document"><header><div><h1>${escapeHtml(content.documentTitle || documentType)}</h1><strong>${escapeHtml(documentNo)}</strong><div>Issued: ${escapeHtml(content.issueDate)}</div></div><div class="seller"><strong>${escapeHtml(seller.businessName || "")}</strong>${address}${registration}${tin}${sst}<div>${escapeHtml(seller.email || "")} ${escapeHtml(seller.phone || "")}</div><div>${escapeHtml(seller.website || "")}</div></div></header><hr/><div class="buyer"><strong>Bill to / Customer</strong><div>${escapeHtml(buyer.name || "")}</div><div>${escapeHtml(buyer.email || "")}</div><div>Order No.: ${escapeHtml(content.orderNo)}</div>${content.invoiceNo ? `<div>Invoice No.: ${escapeHtml(content.invoiceNo)}</div>` : ""}</div><table><thead><tr><th>Description</th><th>Qty</th><th>Unit price</th><th>Amount</th></tr></thead><tbody>${itemRows}</tbody></table><div class="totals"><div>Subtotal: ${escapeHtml(money(Number(content.subtotalMinor || 0), currency))}</div><div>Discount: ${escapeHtml(money(Number(content.discountMinor || 0), currency))}</div><div>${escapeHtml(content.sstLabel || "No SST charged on this document")}</div><h2>Total: ${escapeHtml(money(totalMinor, currency))}</h2></div>${documentType === "RECEIPT" ? `<div><strong>Received via:</strong> ${escapeHtml(content.paymentMethod || "")}</div><div><strong>Payment reference:</strong> ${escapeHtml(content.paymentReference || "Not provided")}</div><div><strong>Receiving bank:</strong> ${escapeHtml(content.receivingBank || "")}</div><div class="paid">Payment received in full</div>` : `<div><strong>Payment status:</strong> Paid</div><div><strong>Payment method:</strong> ${escapeHtml(content.paymentMethod || "")}</div>`}<div class="note">${escapeHtml(content.documentNote || "")}</div><footer>${escapeHtml(content.footer || "")}</footer></section>`;
  }).join("");

  const printHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Sparkpay documents ${escapeHtml(yearMonth)}</title><style>
  @page{size:A4;margin:14mm}*{box-sizing:border-box}body{font:12px/1.5 Arial,sans-serif;color:#172033;margin:0}.toolbar{position:sticky;top:0;padding:12px;background:#f5f7fa;border-bottom:1px solid #d8dee8}.toolbar button{padding:8px 14px}.document{min-height:260mm;page-break-after:always;padding:4mm 0;position:relative}.document:last-child{page-break-after:auto}header{display:flex;justify-content:space-between;gap:24px}h1{font-size:24px;margin:0 0 6px;letter-spacing:1px}.seller{max-width:52%;text-align:right}.buyer{margin:24px 0}.buyer strong{display:block;margin-bottom:6px}table{width:100%;border-collapse:collapse;margin:22px 0}th,td{border-bottom:1px solid #d8dee8;padding:9px 6px;text-align:left}th{background:#f5f7fa}.totals{margin:20px 0 20px auto;width:55%;text-align:right}.totals h2{font-size:18px;border-top:2px solid #172033;padding-top:10px}.paid{margin-top:14px;font-weight:bold;color:#176b46}.note{margin-top:24px;color:#667085;font-size:10px}footer{position:absolute;bottom:6mm;left:0;right:0;color:#667085;border-top:1px solid #d8dee8;padding-top:8px}@media print{.toolbar{display:none}.document{min-height:260mm}}
  </style></head><body><div class="toolbar"><strong>Monthly document pack · ${escapeHtml(yearMonth)} · ${documents.length} documents</strong> <button onclick="window.print()">Print / Save as PDF</button><span> Choose “Save as PDF” in the browser print dialog.</span></div>${pages || "<p>No issued documents in this period.</p>"}</body></html>`;

  return {
    yearMonth,
    rowCount: rows.length,
    json,
    csv: csvText,
    printHtml,
    documents: documents.map(({ content, ...row }) => ({ ...row, content })),
  };
}
