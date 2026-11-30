# 0032 payment receipts and manual fulfilment

This migration is additive and follows the Wrangler D1 migration policy documented here.
Existing orders default to `AUTO`, preserving current automatic fulfilment behaviour.

It adds:
- immutable invoice and receipt JSON snapshots, each with its own sequential document number;
- monthly JSON and CSV exports for both document types;
- explicit order fulfilment mode (`AUTO` or `MANUAL`);
- payment reference and manual supplier reference/note fields;
- an effective date for account opening balances.

## Monthly offline PDF archive

In Admin → Accounting, select the month and click **Download selected month's accounting ZIP**.
The ZIP contains the full monthly accounting pack, including:
- `19_invoices.csv` and `20_invoice_snapshots.json`;
- `17_receipts.csv` and `18_receipt_snapshots.json`;
- the other monthly accounting, tax, settlement and audit exports.

The website does not render, store, or email PDFs. To make personal PDF copies locally:

```bash
python -m pip install reportlab
python scripts/generate_invoice_receipt_pdfs.py Sparkpay-2026-11-accounting-pack.zip
```

The script writes separate `Invoices/` and `Receipts/` folders under `Sparkpay-PDF-Archive/`.
It reads the original JSON snapshots (and the receipt bank-transfer reference from the export record),
does not modify the ZIP, and does not upload or send the generated PDFs. A local CJK font is
auto-detected on common Windows/macOS/Linux installations; if needed, pass `--font` with a
local TTF/TTC font path.

## Seller profile

The migration seeds the seller profile with the existing SSM registration number:
`202603310655 (PG0596685-T)`. The profile can be edited in Admin → Accounting. TIN,
business address, business contact details and SST registration number are left blank until
the operator supplies the correct information.

## Migration

Do not manually execute this file and then run Wrangler migrations without first recording/checking
the migration state. Prefer `bun run db:migrate:remote` so Wrangler records the migration in
`d1_migrations`.
