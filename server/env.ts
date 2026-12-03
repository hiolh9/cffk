import { env as cloudflareEnv } from "cloudflare:workers";

type AppEnv = typeof cloudflareEnv & {
  ADMIN_PATH?: string;
  ADMIN_IP_ALLOWLIST?: string;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_URL?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** HTTPS Fly.io relay endpoint; set as a Cloudflare Worker Secret. */
  MOOGOLD_RELAY_URL?: string;
  /** Shared HMAC secret; set as a Cloudflare Worker Secret. */
  MOOGOLD_RELAY_SECRET?: string;
  /** SideShift legacy account secret (32 chars), stored as a Worker Secret. */
  SIDESHIFT_ACCOUNT_SECRET?: string;
  /** SideShift Ed25519 public key (64 hex chars). */
  SIDESHIFT_PUBLIC_KEY?: string;
  /** SideShift Ed25519 private seed (64 hex chars), stored as a Worker Secret. */
  SIDESHIFT_PRIVATE_KEY?: string;
  /** SideShift account ID used as affiliateId. */
  SIDESHIFT_AFFILIATE_ID?: string;
  /** Paymegate Custom EVM payout wallet; also used as SideShift refund destination. */
  SIDESHIFT_REFUND_ADDRESS?: string;
  /** Optional dedicated Base mainnet JSON-RPC URL for verified USDC payout receipts. */
  BASE_RPC_URL?: string;
};

export const env = cloudflareEnv as AppEnv;
