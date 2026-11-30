# Wrangler D1 migrations

This directory is the Wrangler D1 migration directory configured in `wrangler.jsonc`.

It intentionally starts at migration `0031`. Production already contains schema changes from legacy migrations `0005` through `0030`, but the production `d1_migrations` table only records migrations `0000` through `0004`. Replaying those unrecorded historical files could duplicate tables or columns.

Do not copy legacy migrations `0005`–`0030` into this directory.

The canonical Drizzle migration source remains `database/migrations`. For each future schema change, create the Drizzle migration as usual, then review and copy that *new* SQL file into this directory before running Wrangler D1 migrations. Keep applied D1 migration files immutable. Do not use this directory as a copy of the entire legacy Drizzle migration history.
