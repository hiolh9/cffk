# Wrangler D1 migrations

This directory is the Wrangler D1 migration directory configured in `wrangler.jsonc`.

It intentionally starts at migration `0031`. Production already contains schema changes from legacy migrations `0005` through `0030`, but the production `d1_migrations` table only records migrations `0000` through `0004`. Replaying those unrecorded historical files could duplicate tables or columns.

Do not copy legacy migrations `0005`–`0030` into this directory.

The canonical Drizzle migration source remains `database/migrations`. For each future schema change, create the Drizzle migration as usual, then review and copy that *new* SQL file into this directory before running Wrangler D1 migrations. Keep applied D1 migration files immutable. Do not use this directory as a copy of the entire legacy Drizzle migration history.


Migration 0049 adds per-network SideShift gas reserve policy storage and zero-balance Turnkey gas ledger accounts for Ethereum, Base, Arbitrum, Optimism, Polygon, BSC and Avalanche. It depends on the custodian columns introduced by migration 0047. Keep the two migration copies byte-for-byte identical. The migration creates no opening gas balances and does not enable automatic gas top-ups.


Migration 0050 adds durable idempotent SideShift native-gas top-up lifecycle records. It stores quote, source transfer, settlement and destination-balance evidence separately from MooGold reloads. It does not execute conversions or enable automation.


Migration 0051 adds a partial unique index that permits at most one active or manual-review gas top-up per EVM network. A paused/manual-review row intentionally blocks another refill until an operator resolves it. It does not enable automatic signing or transfers.
