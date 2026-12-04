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
  /** Stable public IP sent in SideShift x-user-ip for scheduled reload creation. */
  SIDESHIFT_AUTOMATION_USER_IP?: string;
  /** TronGrid API key for confirmed TRC-20 settlement lookups. */
  TRONGRID_API_KEY?: string;
  /** Public EVM payout address configured in Paymegate (e.g. the merchant MetaMask address). No private key. */
  PAYMEGATE_EVM_PAYOUT_ADDRESS?: string;
  /** Optional JSON map of EVM network keys to HTTPS JSON-RPC URLs, e.g. {"ETHEREUM":"https://...","BASE":"https://..."}. */
  PAYMEGATE_EVM_RPC_URLS?: string;
  /** SideShift refund destination; retained as a backwards-compatible payout-address fallback. */
  SIDESHIFT_REFUND_ADDRESS?: string;
  /** Optional dedicated Base mainnet JSON-RPC URL; overrides the default Base public endpoint. */
  BASE_RPC_URL?: string;
  /** Turnkey API public key (compressed P-256 hex) for a dedicated restricted signer user. */
  TURNKEY_API_PUBLIC_KEY?: string;
  /** Turnkey API authentication-key private scalar (P-256 hex); this is NOT the MetaMask wallet private key. Use a dedicated restricted API user, never a root/admin key. */
  TURNKEY_API_PRIVATE_KEY?: string;
  /** Turnkey organization that owns the imported MetaMask wallet. */
  TURNKEY_ORGANIZATION_ID?: string;
  /** Turnkey wallet account address (must equal PAYMEGATE_EVM_PAYOUT_ADDRESS). */
  TURNKEY_SIGN_WITH?: string;
  /** Optional Turnkey API origin; defaults to https://api.turnkey.com. */
  TURNKEY_API_URL?: string;
  /** Explicitly opt into SideShift ERC-20 transfer automation only after enforcing a matching Turnkey transaction policy in the Turnkey organization. */
  SIDESHIFT_AUTO_TRANSFER_ENABLED?: string;
  /** Required literal acknowledgment: SIDESHIFT_DYNAMIC_RECIPIENT_RISK_ACK; setting this does not create or verify the Turnkey policy. */
  SIDESHIFT_AUTO_TRANSFER_POLICY_ACK?: string;
  /** Required maximum estimated native gas cost per SideShift funding transaction, in MYR. */
  SIDESHIFT_AUTO_MAX_GAS_FEE_MYR?: string;
};

export const env = cloudflareEnv as AppEnv;
