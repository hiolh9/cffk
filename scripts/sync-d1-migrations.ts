import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const sourceDir = fileURLToPath(new URL("../database/migrations/", import.meta.url));
const d1Dir = fileURLToPath(new URL("../database/d1-migrations/", import.meta.url));
const firstD1ManagedMigration = 31;

// Production already has the schema changes from legacy migrations 0005–0030,
// but its d1_migrations table does not consistently record those files.
// Keep Wrangler's migration directory limited to 0031 onward so it cannot
// replay historical ALTER TABLE / CREATE TABLE statements against production.
mkdirSync(d1Dir, { recursive: true });

const migrationFiles = readdirSync(sourceDir)
  .filter((name) => /^\d{4}_[\w.-]+\.sql$/.test(name))
  .filter((name) => Number(name.slice(0, 4)) >= firstD1ManagedMigration)
  .sort();

for (const name of migrationFiles) {
  const sourcePath = join(sourceDir, name);
  const targetPath = join(d1Dir, name);
  const source = readFileSync(sourcePath, "utf8");

  if (existsSync(targetPath)) {
    const existing = readFileSync(targetPath, "utf8");
    if (existing !== source) {
      throw new Error(`D1 migration ${name} already exists and differs from the Drizzle migration. Never overwrite an applied D1 migration.`);
    }
    continue;
  }

  copyFileSync(sourcePath, targetPath);
  console.log(`Prepared D1 migration: ${name}`);
}
