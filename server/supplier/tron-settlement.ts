const TRON_GRID_ORIGIN = "https://api.trongrid.io";
export const TRON_USDT_CONTRACT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";

export type VerifiedTronUsdtTransfer = {
  transactionId: string;
  from: string;
  to: string;
  quantity: string;
  blockTimestamp: Date;
  contractAddress: string;
};

type TronGridTransfer = {
  transaction_id?: unknown;
  type?: unknown;
  from?: unknown;
  to?: unknown;
  value?: unknown;
  block_timestamp?: unknown;
  token_info?: { address?: unknown; symbol?: unknown; decimals?: unknown };
};

export function parseConfirmedTronUsdtTransfer(
  rows: unknown,
  input: { transactionId: string; destinationAddress: string; expectedAmount: string; minTimestamp?: Date },
): VerifiedTronUsdtTransfer | null {
  const transactionId = input.transactionId.trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(transactionId)) throw new Error("SIDESHIFT_TRON_TX_HASH_INVALID");
  if (!/^T[1-9A-HJ-NP-Za-km-z]{25,36}$/.test(input.destinationAddress)) throw new Error("SIDESHIFT_TRON_DESTINATION_INVALID");
  const expected = parseUnits(input.expectedAmount, 6);
  if (expected === null || expected <= 0n) throw new Error("SIDESHIFT_TRON_EXPECTED_AMOUNT_INVALID");
  const data = Array.isArray(rows) ? rows as TronGridTransfer[] : [];
  const matches = data.filter((row) => {
    const token = row.token_info;
    return typeof row.transaction_id === "string"
      && row.transaction_id.toLowerCase() === transactionId
      && row.type === "Transfer"
      && typeof row.to === "string"
      && row.to === input.destinationAddress
      && typeof token?.address === "string"
      && token.address === TRON_USDT_CONTRACT
      && String(token.symbol ?? "").toUpperCase() === "USDT"
      && Number(token.decimals) === 6;
  });
  if (matches.length !== 1) return null;
  const row = matches[0]!;
  if (typeof row.value !== "string" || !/^\d{1,40}$/.test(row.value) || BigInt(row.value) !== expected) return null;
  const timestamp = Number(row.block_timestamp);
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) return null;
  if (input.minTimestamp) {
    const minimumTimestamp = input.minTimestamp.getTime();
    if (!Number.isFinite(minimumTimestamp)) throw new Error("SIDESHIFT_TRON_MIN_TIMESTAMP_INVALID");
    // Keep the same five-minute tolerance as the TRON Grid query, but enforce it
    // locally as well in case an upstream/cache ignores the min_timestamp filter.
    if (timestamp < minimumTimestamp - 5 * 60_000) return null;
  }
  const from = typeof row.from === "string" ? row.from : "";
  if (!/^T[1-9A-HJ-NP-Za-km-z]{25,36}$/.test(from)) return null;
  return { transactionId, from, to: input.destinationAddress, quantity: input.expectedAmount, blockTimestamp: new Date(timestamp), contractAddress: TRON_USDT_CONTRACT };
}

function parseUnits(value: string, decimals: number): bigint | null {
  const match = /^(\d{1,24})(?:\.(\d+))?$/.exec(String(value ?? "").trim());
  if (!match) return null;
  const fraction = match[2] ?? "";
  if (fraction.length > decimals && /[1-9]/.test(fraction.slice(decimals))) return null;
  return BigInt(match[1]!) * (10n ** BigInt(decimals)) + BigInt(fraction.slice(0, decimals).padEnd(decimals, "0") || "0");
}

/** Query only solidified TRC-20 history for the exact dynamic MooGold payment address. */
export async function verifyMooGoldTronUsdtSettlement(
  runtime: Record<string, unknown>,
  input: { transactionId: string; destinationAddress: string; expectedAmount: string; minTimestamp?: Date },
): Promise<VerifiedTronUsdtTransfer | null> {
  const transactionId = input.transactionId.trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(transactionId)) throw new Error("SIDESHIFT_TRON_TX_HASH_INVALID");
  if (!/^T[1-9A-HJ-NP-Za-km-z]{25,36}$/.test(input.destinationAddress)) throw new Error("SIDESHIFT_TRON_DESTINATION_INVALID");
  const url = new URL(`/v1/accounts/${encodeURIComponent(input.destinationAddress)}/transactions/trc20`, TRON_GRID_ORIGIN);
  url.searchParams.set("only_confirmed", "true");
  url.searchParams.set("limit", "200");
  url.searchParams.set("contract_address", TRON_USDT_CONTRACT);
  url.searchParams.set("only_to", "true");
  if (input.minTimestamp && Number.isFinite(input.minTimestamp.getTime())) url.searchParams.set("min_timestamp", String(input.minTimestamp.getTime() - 5 * 60_000));
  const headers = new Headers({ accept: "application/json" });
  const apiKey = String(runtime.TRONGRID_API_KEY ?? "").trim();
  if (apiKey) headers.set("TRON-PRO-API-KEY", apiKey);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, { headers, redirect: "manual", signal: controller.signal });
    if (response.status >= 300 && response.status < 400) throw new Error("SIDESHIFT_TRONGRID_REDIRECT_REJECTED");
    if (response.status === 429) throw new Error("SIDESHIFT_TRONGRID_RATE_LIMITED");
    if (!response.ok) throw new Error(`SIDESHIFT_TRONGRID_HTTP_${response.status}`);
    const payload = await response.json() as { success?: unknown; data?: unknown };
    if (payload.success !== true) throw new Error("SIDESHIFT_TRONGRID_RESPONSE_UNSUCCESSFUL");
    return parseConfirmedTronUsdtTransfer(payload.data, input);
  } finally { clearTimeout(timeout); }
}