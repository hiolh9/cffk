import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { auditLog } from "@/database/drizzle/schema-accounting";
import { getTurnkeyEvmAutomationAssets } from "./evm-transfer";

export type TurnkeyGasSourcePreflightItem = {
  network: string;
  assetSymbol: string;
  tokenContractAddress: string;
  status: "PASSED" | "FAILED" | "NOT_TESTED";
  testedAt: string | null;
  errorCode: string | null;
  retryAt: string | null;
};

export async function getTurnkeyGasSourcePreflightStatus(
  database: D1Database,
  runtime: Record<string, unknown>,
  now = new Date(),
) {
  const walletAddress = String(runtime.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? runtime.SIDESHIFT_REFUND_ADDRESS ?? "").trim().toLowerCase();
  const configured = getTurnkeyEvmAutomationAssets(runtime);
  if (!configured.length) {
    return { walletAddress, ready: false, checkedAt: now.toISOString(), total: 0, passed: 0, failed: 0, remaining: 0, assets: [] as TurnkeyGasSourcePreflightItem[] };
  }
  const db = createDrizzleDb(database);
  const rows = await db.select({
    action: auditLog.action,
    afterJson: auditLog.afterJson,
    createdAt: auditLog.createdAt,
  }).from(auditLog).where(and(
    eq(auditLog.entityType, "digitalAssetWallet"),
    eq(auditLog.entityId, walletAddress),
    inArray(auditLog.action, [
      "TURNKEY_GAS_SOURCE_SIGNER_PREFLIGHT_SUCCEEDED",
      "TURNKEY_GAS_SOURCE_SIGNER_PREFLIGHT_FAILED",
    ]),
    gte(auditLog.createdAt, new Date(now.getTime() - 7 * 86_400_000)),
  )).orderBy(desc(auditLog.createdAt)).limit(500);

  const latest = new Map<string, { action: string; after: Record<string, unknown>; createdAt: Date }>();
  for (const row of rows) {
    let after: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(row.afterJson ?? "{}") as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) after = parsed as Record<string, unknown>;
    } catch {
      continue;
    }
    const network = String(after.network ?? "").toUpperCase();
    const assetSymbol = String(after.assetSymbol ?? after.asset ?? "").toUpperCase();
    if (!network || !assetSymbol) continue;
    const key = `${network}:${assetSymbol}`;
    if (!latest.has(key)) latest.set(key, { action: row.action, after, createdAt: row.createdAt });
  }

  const assets: TurnkeyGasSourcePreflightItem[] = configured.map((asset) => {
    const item = latest.get(`${asset.network}:${asset.assetSymbol}`);
    if (!item) {
      return {
        network: asset.network,
        assetSymbol: asset.assetSymbol,
        tokenContractAddress: asset.tokenContractAddress,
        status: "NOT_TESTED",
        testedAt: null,
        errorCode: null,
        retryAt: null,
      };
    }
    const passed = item.action === "TURNKEY_GAS_SOURCE_SIGNER_PREFLIGHT_SUCCEEDED";
    const fresh = item.createdAt.getTime() >= now.getTime() - 24 * 60 * 60_000;
    const cooldownMs = String(item.after.errorCode ?? "").includes("429") ? 60 * 60_000 : 5 * 60_000;
    const retryAt = passed ? null : new Date(item.createdAt.getTime() + cooldownMs).toISOString();
    return {
      network: asset.network,
      assetSymbol: asset.assetSymbol,
      tokenContractAddress: asset.tokenContractAddress,
      status: passed && fresh ? "PASSED" : passed ? "NOT_TESTED" : "FAILED",
      testedAt: item.createdAt.toISOString(),
      errorCode: passed ? null : String(item.after.errorCode ?? "TURNKEY_GAS_SIGNER_PREFLIGHT_FAILED"),
      retryAt,
    };
  });
  const passed = assets.filter((item) => item.status === "PASSED").length;
  const failed = assets.filter((item) => item.status === "FAILED").length;
  return {
    walletAddress,
    ready: passed === configured.length,
    checkedAt: now.toISOString(),
    total: configured.length,
    passed,
    failed,
    remaining: configured.length - passed,
    assets,
  };
}
