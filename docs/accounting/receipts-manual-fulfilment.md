# 0032 payment receipts and manual fulfilment

This migration is additive and follows the Wrangler D1 migration policy documented here.
Existing orders default to `AUTO`, preserving current automatic fulfilment behaviour.

It adds:
- immutable invoice and receipt snapshots, each with a per-year document number;\n- monthly JSON and CSV exports for both document types, ready for offline PDF generation with Python;
- explicit order fulfilment mode (`AUTO` or `MANUAL`);
- payment reference and manual supplier reference/note fields;
- an effective date for account opening balances.

Do not manually execute this file and then run Wrangler migrations without first recording/checking the migration state. Prefer `bun run db:migrate:remote` so Wrangler records the migration in `d1_migrations`.
