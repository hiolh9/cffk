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
};

export const env = cloudflareEnv as AppEnv;
