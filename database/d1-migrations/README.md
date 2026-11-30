# Wrangler D1 migrations

This directory is the Wrangler D1 migration directory configured in `wrangler.jsonc`.

It intentionally starts at migration `0031`. Production already contains schema changes from legacy migrations `0005` through `0030`, but the production `d1_migrations` table only records migrations `0000` through `0004`. Replaying those unrecorded historical files could duplicate tables or columns.

Do not copy legacy migrations `0005`–`0030` into this directory.

The Drizzle source of truth remains `database/migrations`. Running `bun run db:generate` also runs `scripts/sync-d1-migrations.ts`, which copies newly generated migrations numbered `0031` or later into this directory. Applied D1 migration files are immutable.
