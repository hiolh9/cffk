#!/usr/bin/env python3
"""Generate personal, offline PDF copies from a Sparkpay monthly accounting ZIP.

Usage:
  python -m pip install reportlab
  python scripts/generate_invoice_receipt_pdfs.py Sparkpay-2026-11-accounting-pack.zip
  python scripts/generate_invoice_receipt_pdfs.py ./monthly-pack --output ./my-pdf-archive

The website only exports immutable JSON/CSV. This script runs locally and never
uploads PDFs or sends them to customers.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import zipfile
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle


def find_font(explicit: str | None) -> str | None:
    candidates = [explicit] if explicit else []
    candidates += [
        r"C:\\Windows\\Fonts\\msyh.ttc",
        r"C:\\Windows\\Fonts\\msyh.ttf",
        r"C:\\Windows\\Fonts\\simhei.ttf",
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/STHeiti Medium.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ]
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return candidate
    return None


def setup_font(font_path: str | None) -> tuple[str, str]:
    if font_path:
        try:
            pdfmetrics.registerFont(TTFont("SparkpayUnicode", font_path, subfontIndex=0))
            return "SparkpayUnicode", "SparkpayUnicode"
        except Exception as exc:  # noqa: BLE001
            raise SystemExit(f"Cannot load font {font_path}: {exc}") from exc
    return "Helvetica", "Helvetica-Bold"


def money(minor: Any, currency: str) -> str:
    decimals = 0 if str(currency).upper() in {"JPY", "KRW", "VND"} else 2
    amount = Decimal(str(minor or 0)) / (Decimal(10) ** decimals)
    return f"{currency.upper()} {amount:,.{decimals}f}"


def local_date(value: Any) -> str:
    if not value:
        return ""
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed.astimezone(ZoneInfo("Asia/Kuala_Lumpur")).strftime("%d %b %Y, %H:%M")
    except (TypeError, ValueError):
        return str(value)


def safe_filename(value: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", value).strip("._") or "document"


def load_json_files(source: Path) -> dict[str, Any]:
    payload: dict[str, Any] = {}
    if source.is_file() and source.suffix.lower() == ".zip":
        with zipfile.ZipFile(source) as archive:
            for name in archive.namelist():
                if name.endswith("_invoice_snapshots.json") or name.endswith("_receipt_snapshots.json"):
                    payload[Path(name).name] = json.loads(archive.read(name).decode("utf-8-sig"))
    elif source.is_dir():
        for pattern in ("*_invoice_snapshots.json", "*_receipt_snapshots.json"):
            for path in source.glob(pattern):
                payload[path.name] = json.loads(path.read_text(encoding="utf-8-sig"))
    else:
        raise SystemExit("Input must be a monthly ZIP file or a folder containing snapshot JSON files.")
    if not payload:
        raise SystemExit("No invoice/receipt snapshot JSON files found in the input.")
    return payload


def paragraph(text: Any, style: ParagraphStyle) -> Paragraph:
    value = "" if text is None else str(text)
    return Paragraph(escape(value).replace("\\n", "<br/>"), style)


def build_document(
    record: dict[str, Any],
    document_type: str,
    destination: Path,
    regular_font: str,
    bold_font: str,
) -> None:
    snapshot = record.get("snapshot") or {}
    seller = snapshot.get("seller") or {}
    customer = snapshot.get("customer") or {}
    items = snapshot.get("items") or []
    currency = str(snapshot.get("currency") or record.get("currency") or "MYR")
    is_invoice = document_type == "INVOICE"
    number = str(snapshot.get("invoiceNo") if is_invoice else snapshot.get("receiptNo")
                 or record.get("invoiceNo") or record.get("receiptNo") or "DOCUMENT")
    issue_date = snapshot.get("invoiceDate") if is_invoice else snapshot.get("receiptDate")
    total_minor = snapshot.get("totalMinor") if is_invoice else snapshot.get("receivedAmountMinor")
    status = str(record.get("status") or "ISSUED").upper()

    styles = getSampleStyleSheet()
    title = ParagraphStyle("DocTitle", parent=styles["Title"], fontName=bold_font,
                           fontSize=19, leading=24, alignment=TA_CENTER, spaceAfter=4 * mm)
    subtitle = ParagraphStyle("Subtitle", parent=styles["Normal"], fontName=regular_font,
                              fontSize=9, leading=13, alignment=TA_CENTER, textColor=colors.HexColor("#555555"))
    heading = ParagraphStyle("Section", parent=styles["Heading3"], fontName=bold_font,
                             fontSize=10, leading=13, spaceBefore=4 * mm, spaceAfter=2 * mm)
    body = ParagraphStyle("Body", parent=styles["BodyText"], fontName=regular_font,
                          fontSize=8.5, leading=12)
    small = ParagraphStyle("Small", parent=body, fontSize=7.5, leading=10)
    right = ParagraphStyle("Right", parent=body, alignment=TA_RIGHT)
    centre = ParagraphStyle("Centre", parent=body, alignment=TA_CENTER)

    story = [
        paragraph("INVOICE" if is_invoice else "PAYMENT RECEIPT", title),
        paragraph(number, subtitle),
        Spacer(1, 5 * mm),
    ]
    if status != "ISSUED":
        story.extend([paragraph(f"DOCUMENT STATUS: {status}", heading), Spacer(1, 2 * mm)])

    seller_lines = [seller.get("businessName"), seller.get("registrationNo") and f"SSM: {seller['registrationNo']}",
                    seller.get("tin") and f"TIN: {seller['tin']}", seller.get("sstRegistrationNo") and f"SST: {seller['sstRegistrationNo']}",
                    seller.get("address"), seller.get("email"), seller.get("phone")]
    seller_text = "<br/>".join(escape(str(line)) for line in seller_lines if line)
    customer_text = "<br/>".join(escape(str(line)) for line in
                                 [customer.get("contact"), f"Contact type: {customer.get('contactType')}" if customer.get("contactType") else None] if line)
    info = [
        [paragraph("SELLER", heading), paragraph("CUSTOMER", heading)],
        [Paragraph(seller_text or "—", body), Paragraph(customer_text or "—", body)],
        [paragraph("Document date", small), paragraph("Order number", small)],
        [paragraph(local_date(issue_date), body), paragraph(snapshot.get("orderNo") or "—", body)],
    ]
    info_table = Table(info, colWidths=[88 * mm, 88 * mm])
    info_table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5 * mm),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 2 * mm),
    ]))
    story.extend([info_table, paragraph("ITEM DETAILS", heading)])

    item_rows = [[paragraph("Description", small), paragraph("Qty", small),
                  paragraph("Unit price", small), paragraph("Line total", small)]]
    for item in items:
        quantity = item.get("quantity", 1)
        unit = item.get("unitPriceMinor", 0)
        line_total = item.get("lineTotalMinor")
        if line_total is None:
            line_total = Decimal(str(unit or 0)) * Decimal(str(quantity or 0))
        item_rows.append([
            paragraph(item.get("description") or "Digital product", body),
            paragraph(quantity, right),
            paragraph(money(unit, currency), right),
            paragraph(money(line_total, currency), right),
        ])
    item_table = Table(item_rows, colWidths=[86 * mm, 18 * mm, 36 * mm, 36 * mm], repeatRows=1)
    item_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#EEF2F7")),
        ("GRID", (0, 0), (-1, -1), 0.35, colors.HexColor("#D5DCE5")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("ALIGN", (1, 1), (-1, -1), "RIGHT"),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))
    story.extend([item_table, Spacer(1, 4 * mm)])

    summary_rows = [
        [paragraph("Subtotal", body), paragraph(money(snapshot.get("subtotalMinor"), currency), right)],
        [paragraph("Discount", body), paragraph(money(snapshot.get("discountMinor"), currency), right)],
    ]
    payment_fee_minor = int(snapshot.get("paymentFeeMinor") or 0)
    if payment_fee_minor > 0:
        summary_rows.append([
            paragraph("Payment method fee / 支付方式手续费", body),
            paragraph(money(payment_fee_minor, currency), right),
        ])
    tax = snapshot.get("tax") or {}
    if tax.get("sstApplicable") or tax.get("sstAmountMyrCents"):
        summary_rows.append([paragraph("SST", body), paragraph(money(tax.get("sstAmountMyrCents"), "MYR"), right)])
    if tax.get("localTaxCollectedMyrCents"):
        summary_rows.append([paragraph("Other tax collected", body),
                             paragraph(money(tax.get("localTaxCollectedMyrCents"), "MYR"), right)])
    summary_rows.append([
        paragraph("TOTAL" if is_invoice else "AMOUNT RECEIVED", heading),
        paragraph(money(total_minor, currency), right),
    ])
    summary = Table(summary_rows, colWidths=[54 * mm, 40 * mm], hAlign="RIGHT")
    summary.setStyle(TableStyle([
        ("LINEABOVE", (0, -1), (-1, -1), 0.8, colors.HexColor("#334155")),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 4),
        ("RIGHTPADDING", (0, 0), (-1, -1), 4),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]))
    story.extend([summary, paragraph("PAYMENT DETAILS", heading)])
    payment = snapshot.get("payment") or {}
    payment_rows = [
        [paragraph("Method", small), paragraph(payment.get("method") or "—", body)],
        [paragraph("Reference", small), paragraph(payment.get("reference") or "—", body)],
    ]
    bank_reference = record.get("bankTransferReference")
    if bank_reference:
        payment_rows.append([paragraph("Bank transfer reference", small), paragraph(bank_reference, body)])
    if payment.get("provider") or payment.get("channel"):
        payment_rows.append([paragraph("Provider / channel", small),
                             paragraph(" / ".join(str(x) for x in [payment.get("provider"), payment.get("channel")] if x), body)])
    payment_table = Table(payment_rows, colWidths=[45 * mm, 125 * mm])
    payment_table.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"),
                                       ("LEFTPADDING", (0, 0), (-1, -1), 0),
                                       ("BOTTOMPADDING", (0, 0), (-1, -1), 2)]))
    story.extend([payment_table, Spacer(1, 8 * mm),
                  paragraph("Personal archive copy generated locally from the original JSON snapshot.", small)])

    destination.parent.mkdir(parents=True, exist_ok=True)
    doc = SimpleDocTemplate(str(destination), pagesize=A4, rightMargin=20 * mm,
                            leftMargin=20 * mm, topMargin=18 * mm, bottomMargin=18 * mm)
    doc.build(story)


def main() -> int:
    parser = argparse.ArgumentParser(description="Batch-render Sparkpay invoice and receipt JSON snapshots to local PDFs.")
    parser.add_argument("input", type=Path, help="Monthly accounting ZIP or extracted folder")
    parser.add_argument("--output", type=Path, default=None, help="Output folder (default: ./Sparkpay-PDF-Archive)")
    parser.add_argument("--font", type=str, default=None, help="Optional TTF/TTC font path for Chinese text")
    args = parser.parse_args()

    source = args.input.expanduser().resolve()
    output = (args.output or Path.cwd() / "Sparkpay-PDF-Archive").expanduser().resolve()
    font_path = find_font(args.font)
    regular_font, bold_font = setup_font(font_path)
    if not font_path:
        print("Warning: no CJK font found. Chinese text may not render; pass --font with a local TTF/TTC font.", file=sys.stderr)

    files = load_json_files(source)
    created = {"invoices": 0, "receipts": 0}
    for filename, records in files.items():
        if not isinstance(records, list):
            print(f"Skip {filename}: expected a JSON array", file=sys.stderr)
            continue
        is_invoice = "invoice" in filename.lower()
        kind = "INVOICE" if is_invoice else "RECEIPT"
        folder = output / ("Invoices" if is_invoice else "Receipts")
        for record in records:
            if not isinstance(record, dict):
                continue
            snapshot = record.get("snapshot") or {}
            number = (snapshot.get("invoiceNo") if is_invoice else snapshot.get("receiptNo"))
            number = number or record.get("invoiceNo") or record.get("receiptNo") or f"{kind}-{record.get('orderId', 'UNKNOWN')}"
            destination = folder / f"{safe_filename(str(number))}.pdf"
            build_document(record, kind, destination, regular_font, bold_font)
            created["invoices" if is_invoice else "receipts"] += 1

    print(f"Created {created['invoices']} invoice PDF(s) and {created['receipts']} receipt PDF(s) in: {output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
