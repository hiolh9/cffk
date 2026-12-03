type SideShiftRuntime = Record<string, unknown>;

export type SideShiftQuote = {
  id: string;
  depositAmount: string;
  settleAmount: string;
  rate: string;
  expiresAt: string;
  affiliateId?: string;
};

export type SideShiftShift = {
  id: string;
  status: string;
  depositCoin: string;
  depositNetwork: string;
  depositAddress: string;
  depositAmount: string;
  settleCoin: string;
  settleNetwork: string;
  settleAddress: string;
  settleAmount?: string;
  quoteId: string;
  expiresAt: string;
  rate: string;
  depositHash?: string;
  settleHash?: string;
  updatedAt?: string;
  issue?: string;
};

type SideShiftCoin = { coin: string; networks: string[]; depositVariableOnly?: string[] | boolean; settleVariableOnly?: string[] | boolean; depositOffline?: string[] | boolean; settleOffline?: string[] | boolean };

type SideShiftConfig = {
  accountSecret?: string;
  publicKey?: string;
  privateKey?: string;
  affiliateId: string;
  refundAddress: string;
};

const API_BASE = "https://sideshift.ai";
const HEX_32 = /^[0-9a-f]{64}$/i;
const EVM_ADDRESS = /^0x[0-9a-f]{40}$/i;
const PKCS8_ED25519_PREFIX = "302e020100300506032b657004220420";

function readString(runtime: SideShiftRuntime, key: string) {
  const value = runtime[key];
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

export function getSideShiftConfig(runtime: SideShiftRuntime): SideShiftConfig {
  const config: SideShiftConfig = {
    accountSecret: readString(runtime, "SIDESHIFT_ACCOUNT_SECRET") || undefined,
    publicKey: readString(runtime, "SIDESHIFT_PUBLIC_KEY") || undefined,
    privateKey: readString(runtime, "SIDESHIFT_PRIVATE_KEY") || undefined,
    affiliateId: readString(runtime, "SIDESHIFT_AFFILIATE_ID"),
    refundAddress: readString(runtime, "SIDESHIFT_REFUND_ADDRESS"),
  };
  const signedConfigured = Boolean(config.publicKey && config.privateKey);
  const legacyConfigured = Boolean(config.accountSecret);
  if (!config.affiliateId || !config.refundAddress || (!signedConfigured && !legacyConfigured)) {
    throw new Error("SIDESHIFT_CONFIGURATION_INCOMPLETE");
  }
  if (!EVM_ADDRESS.test(config.refundAddress)) throw new Error("SIDESHIFT_REFUND_ADDRESS_INVALID");
  if (signedConfigured && (!HEX_32.test(config.publicKey!) || !HEX_32.test(config.privateKey!))) {
    throw new Error("SIDESHIFT_ED25519_KEY_INVALID");
  }
  return config;
}

function hexToBytes(value: string) {
  const normalized = value.startsWith("0x") ? value.slice(2) : value;
  if (!/^(?:[0-9a-f]{2})+$/i.test(normalized)) throw new Error("SIDESHIFT_HEX_INVALID");
  const bytes = new Uint8Array(normalized.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(normalized.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function bytesToHex(bytes: Uint8Array) {
  return [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
}

async function createSignature(timestamp: string, method: string, path: string, body: string, privateKeyHex: string) {
  const seed = hexToBytes(privateKeyHex);
  if (seed.length !== 32) throw new Error("SIDESHIFT_ED25519_KEY_INVALID");
  const prefix = hexToBytes(PKCS8_ED25519_PREFIX);
  const encoded = new Uint8Array(prefix.length + seed.length);
  encoded.set(prefix, 0);
  encoded.set(seed, prefix.length);
  const key = await crypto.subtle.importKey(
    "pkcs8",
    encoded.buffer,
    { name: "Ed25519" } as Algorithm,
    false,
    ["sign"],
  );
  const message = new TextEncoder().encode(timestamp + method.toUpperCase() + path + body);
  const signature = await crypto.subtle.sign({ name: "Ed25519" } as Algorithm, key, message);
  return bytesToHex(new Uint8Array(signature));
}

function assertUserIp(value: string) {
  const ip = value.trim();
  if (!ip || ip.length > 64 || /[^0-9a-f:.]/i.test(ip)) throw new Error("SIDESHIFT_USER_IP_REQUIRED");
  return ip;
}

async function request<T>(
  runtime: SideShiftRuntime,
  method: "GET" | "POST",
  path: string,
  input?: unknown,
  options: { userIp?: string; authenticated?: boolean } = {},
): Promise<T> {
  const config = getSideShiftConfig(runtime);
  const body = input === undefined ? "" : JSON.stringify(input);
  const headers = new Headers({ accept: "application/json" });
  if (body) headers.set("content-type", "application/json");
  if (options.userIp) headers.set("x-user-ip", assertUserIp(options.userIp));
  if (options.authenticated !== false) {
    if (config.publicKey && config.privateKey) {
      const timestamp = Date.now().toString();
      headers.set("x-sideshift-key", config.publicKey);
      headers.set("x-sideshift-timestamp", timestamp);
      headers.set("x-sideshift-signature", await createSignature(timestamp, method, path, body, config.privateKey));
    } else if (config.accountSecret) {
      headers.set("x-sideshift-secret", config.accountSecret);
    }
  }
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    ...(body ? { body } : {}),
  });
  const text = await response.text();
  let payload: unknown = null;
  try { payload = text ? JSON.parse(text) : null; } catch { /* handled below */ }
  if (!response.ok) {
    const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
    const error = record.error && typeof record.error === "object" ? record.error as Record<string, unknown> : record;
    const code = typeof error.code === "string" ? error.code : `HTTP_${response.status}`;
    const message = typeof error.message === "string" ? error.message : "SideShift API request failed";
    throw new Error(`SIDESHIFT_${code}:${message.slice(0, 240)}`);
  }
  if (!payload || typeof payload !== "object") throw new Error("SIDESHIFT_RESPONSE_INVALID");
  return payload as T;
}

export async function checkSideShiftPermissions(runtime: SideShiftRuntime, userIp: string) {
  const result = await request<{ createShift?: boolean }>(runtime, "GET", "/api/v2/permissions", undefined, {
    userIp,
    authenticated: false,
  });
  return { createShift: result.createShift === true };
}

export async function createSideShiftFixedReload(
  runtime: SideShiftRuntime,
  input: { settleAmount: string; settleAddress: string; userIp: string; externalId: string },
) {
  const config = getSideShiftConfig(runtime);
  if (!/^T[1-9A-HJ-NP-Za-km-z]{25,36}$/.test(input.settleAddress)) {
    throw new Error("SIDESHIFT_TRON_SETTLE_ADDRESS_INVALID");
  }
  const permission = await checkSideShiftPermissions(runtime, input.userIp);
  if (!permission.createShift) throw new Error("SIDESHIFT_USER_NOT_ALLOWED");

  // Check the live network list before requesting a fixed quote. SideShift may
  // pause networks or restrict one side of a pair to variable-rate shifts.
  const coins = await request<SideShiftCoin[]>(runtime, "GET", "/api/v2/coins", undefined, {
    userIp: input.userIp,
    authenticated: false,
  });
  const depositCoin = coins.find((coin) => coin.coin.toUpperCase() === "USDC");
  const settleCoin = coins.find((coin) => coin.coin.toUpperCase() === "USDT");
  const includes = (value: string[] | boolean | undefined, network: string) =>
    Array.isArray(value) && value.some((item) => item.toLowerCase() === network);
  const offline = (value: string[] | boolean | undefined, network: string) =>
    value === true || includes(value, network);
  if (
    !depositCoin?.networks.some((network) => network.toLowerCase() === "base") ||
    !settleCoin?.networks.some((network) => network.toLowerCase() === "tron") ||
    includes(depositCoin.depositVariableOnly, "base") ||
    includes(settleCoin.settleVariableOnly, "tron") ||
    offline(depositCoin.depositOffline, "base") ||
    offline(settleCoin.settleOffline, "tron")
  ) {
    throw new Error("SIDESHIFT_BASE_USDC_TO_TRON_USDT_FIXED_UNAVAILABLE");
  }

  const quote = await request<SideShiftQuote>(runtime, "POST", "/api/v2/quotes", {
    depositCoin: "USDC",
    depositNetwork: "base",
    settleCoin: "USDT",
    settleNetwork: "tron",
    settleAmount: input.settleAmount,
    affiliateId: config.affiliateId,
  }, { userIp: input.userIp });

  const depositAmount = Number(quote.depositAmount);
  const settleAmount = Number(quote.settleAmount);
  const expiresAt = new Date(quote.expiresAt);
  if (
    !quote.id ||
    !Number.isFinite(depositAmount) || depositAmount <= 0 ||
    !Number.isFinite(settleAmount) || settleAmount <= 0 ||
    !Number.isFinite(expiresAt.getTime()) ||
    expiresAt.getTime() <= Date.now() + 30_000 ||
    Math.abs(settleAmount - Number(input.settleAmount)) > 0.00000001
  ) {
    throw new Error("SIDESHIFT_QUOTE_INVALID");
  }

  const shift = await request<SideShiftShift>(runtime, "POST", "/api/v2/shifts/fixed", {
    settleAddress: input.settleAddress,
    refundAddress: config.refundAddress,
    affiliateId: config.affiliateId,
    quoteId: quote.id,
    externalId: input.externalId,
  }, { userIp: input.userIp });

  if (
    !shift.id ||
    !shift.depositAddress ||
    shift.depositCoin?.toUpperCase() !== "USDC" ||
    shift.depositNetwork?.toLowerCase() !== "base" ||
    shift.settleCoin?.toUpperCase() !== "USDT" ||
    shift.settleNetwork?.toLowerCase() !== "tron" ||
    shift.settleAddress !== input.settleAddress ||
    Math.abs(Number(shift.depositAmount) - depositAmount) > 0.00000001 ||
    Math.abs(Number(shift.settleAmount) - Number(input.settleAmount)) > 0.00000001
  ) {
    throw new Error("SIDESHIFT_SHIFT_RESPONSE_MISMATCH");
  }
  return { quote, shift };
}

export async function getSideShiftShift(runtime: SideShiftRuntime, shiftId: string) {
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(shiftId)) throw new Error("SIDESHIFT_SHIFT_ID_INVALID");
  return request<SideShiftShift>(runtime, "GET", `/api/v2/shifts/${encodeURIComponent(shiftId)}`);
}

export function isSideShiftConfigured(runtime: SideShiftRuntime) {
  try { getSideShiftConfig(runtime); return true; } catch { return false; }
}
