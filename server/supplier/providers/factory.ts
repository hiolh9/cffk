import {
  acgCredentialsSchema, dujiaoNextCredentialsSchema, moogoldCredentialsSchema,
  normalizeLegacyProtocolVersion, type SupplierProvider,
} from "../schema";
import { loadSupplierCredentials } from "../credentials";
import { AcgAdapter } from "./acg";
import { AcgV311Adapter } from "./acg-v3.1.1";
import { DujiaoNextAdapter } from "./dujiao-next";
import { MoogoldAdapter } from "./moogold";
import type { SupplierAdapter } from "./types";
import { createMoogoldRelayFetch } from "./moogold-relay-fetch";
import { env } from "../../env";

export function createSupplierAdapter(input: {
  provider: SupplierProvider; protocolVersion: string; baseUrl: string; credentials: unknown;
  currency: string; currencyDecimals: number; fetcher?: typeof fetch;
  /** Deprecated compatibility field; no longer used for network routing. */
  fixieUrl?: string;
  relayUrl?: string; relaySecret?: string; now?: () => number;
}): SupplierAdapter {
  if (input.provider === "acg") {
    const credentials = acgCredentialsSchema.parse(input.credentials);
    if (input.protocolVersion === "acg_v3.1.2_plus") return new AcgAdapter({ ...input, ...credentials });
    if (input.protocolVersion === "acg_v3.1.1") return new AcgV311Adapter({ ...input, ...credentials });
    throw new Error("supplier_protocol_version_invalid");
  }
  if (input.provider === "moogold") {
    if (input.protocolVersion !== "moogold_v1") throw new Error("supplier_protocol_version_invalid");
    const credentials = moogoldCredentialsSchema.parse(input.credentials);
    const relayUrl = input.relayUrl ?? env.MOOGOLD_RELAY_URL;
    const relaySecret = input.relaySecret ?? env.MOOGOLD_RELAY_SECRET;
    if (!input.fetcher && (!relayUrl || !relaySecret)) throw new Error("moogold_relay_not_configured");
    if (relayUrl && !relaySecret) throw new Error("moogold_relay_secret_missing");
    return new MoogoldAdapter({
      ...input,
      // Explicit fetcher injection is for isolated tests only. Production always
      // uses the signed configured IPv6 relay (GCP in the current deployment) and
      // never falls back to Cloudflare direct egress.
      fetcher: input.fetcher ?? createMoogoldRelayFetch(relayUrl!, relaySecret!),
      baseUrl: input.baseUrl || "https://moogold.com",
      partnerId: credentials.partnerId, secretKey: credentials.secretKey, categoryIds: credentials.categoryIds,
    });
  }
  if (input.protocolVersion !== "dujiao_next_v1") throw new Error("supplier_protocol_version_invalid");
  const credentials = dujiaoNextCredentialsSchema.parse(input.credentials);
  return new DujiaoNextAdapter({ ...input, ...credentials });
}

export async function createSupplierAdapterFromAccount(account: {
  provider: SupplierProvider; protocolVersion: string; baseUrl: string; credentialsJson: string;
  currency: string; currencyDecimals: number;
}, options?: { fetcher?: typeof fetch; fixieUrl?: string; relayUrl?: string; relaySecret?: string; now?: () => number }) {
  return createSupplierAdapter({
    provider: account.provider, protocolVersion: normalizeLegacyProtocolVersion(account.provider, account.protocolVersion),
    baseUrl: account.baseUrl, credentials: await loadSupplierCredentials(account.credentialsJson),
    currency: account.currency, currencyDecimals: account.currencyDecimals,
    fetcher: options?.fetcher, fixieUrl: options?.fixieUrl,
    relayUrl: options?.relayUrl, relaySecret: options?.relaySecret, now: options?.now,
  });
}
