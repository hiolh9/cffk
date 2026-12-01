import { eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { orderIdempotency } from "@/database/drizzle/schema";
import { appError } from "@/lib/app-error";

const TTL_MS = 5 * 60 * 1000;
/** Client key: UUID or opaque token, 16–64 chars. */
const KEY_RE = /^[a-zA-Z0-9_-]{16,64}$/;

export function normalizeOrderIdempotencyKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!KEY_RE.test(trimmed)) return null;
  return trimmed;
}

async function hashKey(userId: string, key: string): Promise<string> {
  const bytes = new TextEncoder().encode(`order-idem:v1:${userId}:${key}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Detect only the schema-missing case; transient D1 failures must still surface. */
export function isMissingOrderIdempotencyTableError(error: unknown): boolean {
  const pending: unknown[] = [error];
  const seen = new Set<object>();
  const missingTable = /no such table:\s*(?:main\.)?[`"']?orderIdempotency[`"']?(?:\b|$)/i;

  while (pending.length && seen.size < 8) {
    const current = pending.shift();
    if (typeof current === "string") {
      if (missingTable.test(current)) return true;
      continue;
    }
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);

    const record = current as { message?: unknown; cause?: unknown };
    if (typeof record.message === "string" && missingTable.test(record.message)) return true;
    if (record.cause !== undefined) pending.push(record.cause);
  }
  return false;
}

async function selectIdempotencyByHash(
  db: ReturnType<typeof createDrizzleDb>,
  keyHash: string,
) {
  const [row] = await db
    .select({
      userId: orderIdempotency.userId,
      orderNo: orderIdempotency.orderNo,
      orderId: orderIdempotency.orderId,
      status: orderIdempotency.status,
      expiresAt: orderIdempotency.expiresAt,
    })
    .from(orderIdempotency)
    .where(eq(orderIdempotency.keyHash, keyHash))
    .limit(1);
  return row ?? null;
}

export type OrderIdempotencyHit = {
  keyHash: string;
  orderNo: string;
  orderId: number;
};

export type OrderIdempotencyClaim = {
  keyHash: string;
  isNew: true;
};

/**
 * Claim a client idempotency key for order creation.
 * - Missing/invalid key → null (caller may still require key at higher layer).
 * - Existing complete key within TTL → hit with orderNo.
 * - Concurrent in-flight → IDEMPOTENCY_IN_PROGRESS.
 */
export async function claimOrderIdempotency(
  database: D1Database,
  input: { userId: string; key: string | null | undefined },
): Promise<OrderIdempotencyHit | OrderIdempotencyClaim | null> {
  const key = normalizeOrderIdempotencyKey(input.key);
  if (!key) return null;

  const keyHash = await hashKey(input.userId, key);
  const now = Date.now();
  const db = createDrizzleDb(database);

  let existing: Awaited<ReturnType<typeof selectIdempotencyByHash>> = null;
  try {
    existing = await selectIdempotencyByHash(db, keyHash);
  } catch (cause) {
    if (isMissingOrderIdempotencyTableError(cause)) return null;
    throw cause;
  }

  if (existing) {
    const expiresAt = existing.expiresAt instanceof Date ? existing.expiresAt.getTime() : Number(existing.expiresAt);
    if (existing.userId !== input.userId) appError("IDEMPOTENCY_KEY_CONFLICT");
    if (expiresAt > now && existing.status === "COMPLETE" && existing.orderNo && existing.orderId != null) {
      return { keyHash, orderNo: existing.orderNo, orderId: existing.orderId };
    }
    if (expiresAt > now && existing.status === "PENDING") {
      appError("IDEMPOTENCY_IN_PROGRESS");
    }
  }

  const expiresAt = now + TTL_MS;
  try {
    await database
      .prepare(
        `INSERT INTO orderIdempotency (keyHash, userId, orderNo, orderId, status, expiresAt, createdAt)
         VALUES (?, ?, NULL, NULL, 'PENDING', ?, ?)
         ON CONFLICT(keyHash) DO UPDATE SET
           userId = excluded.userId,
           orderNo = NULL,
           orderId = NULL,
           status = 'PENDING',
           expiresAt = excluded.expiresAt,
           createdAt = excluded.createdAt
         WHERE orderIdempotency.expiresAt <= ? OR orderIdempotency.status != 'COMPLETE'`,
      )
      .bind(keyHash, input.userId, expiresAt, now, now)
      .run();
  } catch (cause) {
    // A deployment with a missing legacy table must not block all checkouts.
    // Other D1 failures are re-thrown so they are not silently hidden.
    if (isMissingOrderIdempotencyTableError(cause)) return null;
    throw cause;
  }

  let again: Awaited<ReturnType<typeof selectIdempotencyByHash>> = null;
  try {
    again = await selectIdempotencyByHash(db, keyHash);
  } catch (cause) {
    if (isMissingOrderIdempotencyTableError(cause)) return null;
    throw cause;
  }

  if (again?.status === "COMPLETE" && again.orderNo && again.orderId != null) {
    const expiresAtMs = again.expiresAt instanceof Date ? again.expiresAt.getTime() : Number(again.expiresAt);
    if (expiresAtMs > now && again.userId === input.userId) {
      return { keyHash, orderNo: again.orderNo, orderId: again.orderId };
    }
  }
  if (again?.status === "PENDING" && again.userId === input.userId && again.orderNo) {
    const expiresAtMs = again.expiresAt instanceof Date ? again.expiresAt.getTime() : Number(again.expiresAt);
    if (expiresAtMs > now) {
      return { keyHash, orderNo: again.orderNo, orderId: again.orderId! };
    }
  }

  return { keyHash, isNew: true };
}

export async function completeOrderIdempotency(
  database: D1Database,
  input: { keyHash: string; orderNo: string; orderId: number },
): Promise<void> {
  try {
    await database
      .prepare(
        `UPDATE orderIdempotency SET orderNo = ?, orderId = ?, status = 'COMPLETE' WHERE keyHash = ?`,
      )
      .bind(input.orderNo, input.orderId, input.keyHash)
      .run();
  } catch {
    // best-effort
  }
}
