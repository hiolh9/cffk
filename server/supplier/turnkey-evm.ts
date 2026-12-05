const TURNKEY_DEFAULT_API_URL = "https://api.turnkey.com";
const P256_P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const P256_B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
const P256_JWK_BYTES = 32;
const P256_API_SCHEME = "SIGNATURE_SCHEME_TK_API_P256";

export type TurnkeyEvmConfig = {
  apiPublicKey: string;
  apiPrivateKey: string;
  organizationId: string;
  signWith: string;
  apiUrl: string;
};

function mod(value: bigint, modulus: bigint) {
  const result = value % modulus;
  return result < 0n ? result + modulus : result;
}

function modPow(base: bigint, exponent: bigint, modulus: bigint) {
  let result = 1n;
  let factor = mod(base, modulus);
  let power = exponent;
  while (power > 0n) {
    if (power & 1n) result = (result * factor) % modulus;
    factor = (factor * factor) % modulus;
    power >>= 1n;
  }
  return result;
}

function hexBytes(value: string) {
  const normalized = value.startsWith("0x") ? value.slice(2) : value;
  if (!/^(?:[0-9a-f]{2})+$/i.test(normalized)) throw new Error("TURNKEY_HEX_INVALID");
  const bytes = new Uint8Array(normalized.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(normalized.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function hexString(bytes: Uint8Array) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fixed32(value: bigint) {
  return hexBytes(value.toString(16).padStart(P256_JWK_BYTES * 2, "0"));
}

function base64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function compressedP256PublicKeyToJwk(publicKeyHex: string, privateKeyHex: string): JsonWebKey {
  if (!/^(?:02|03)[0-9a-f]{64}$/i.test(publicKeyHex) || !/^[0-9a-f]{64}$/i.test(privateKeyHex)) {
    throw new Error("TURNKEY_API_KEY_FORMAT_INVALID");
  }
  const encoded = hexBytes(publicKeyHex);
  const x = BigInt(`0x${hexString(encoded.slice(1))}`);
  if (x >= P256_P) throw new Error("TURNKEY_API_PUBLIC_KEY_INVALID");
  const rhs = mod(x * x * x - 3n * x + P256_B, P256_P);
  let y = modPow(rhs, (P256_P + 1n) / 4n, P256_P);
  if (mod(y * y, P256_P) !== rhs) throw new Error("TURNKEY_API_PUBLIC_KEY_INVALID");
  const wantedParity = encoded[0] === 0x03 ? 1n : 0n;
  if ((y & 1n) !== wantedParity) y = P256_P - y;

  return {
    kty: "EC",
    crv: "P-256",
    x: base64Url(fixed32(x)),
    y: base64Url(fixed32(y)),
    d: base64Url(hexBytes(privateKeyHex)),
    ext: false,
    key_ops: ["sign"],
  };
}

function derInteger(bytes: Uint8Array) {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start += 1;
  const body = bytes.slice(start);
  const needsPrefix = (body[0]! & 0x80) !== 0;
  const result = new Uint8Array(body.length + (needsPrefix ? 1 : 0));
  result.set(body, needsPrefix ? 1 : 0);
  return new Uint8Array([0x02, result.length, ...result]);
}

function rawEcdsaToDer(signature: Uint8Array) {
  if (signature.length !== 64) throw new Error("TURNKEY_API_SIGNATURE_INVALID");
  const r = derInteger(signature.slice(0, 32));
  const s = derInteger(signature.slice(32, 64));
  const length = r.length + s.length;
  return new Uint8Array([0x30, length, ...r, ...s]);
}

async function stampRequest(body: string, config: TurnkeyEvmConfig) {
  const jwk = compressedP256PublicKeyToJwk(config.apiPublicKey, config.apiPrivateKey);
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(body),
  );
  const stamp = {
    publicKey: config.apiPublicKey.toLowerCase(),
    scheme: P256_API_SCHEME,
    signature: hexString(rawEcdsaToDer(new Uint8Array(signature))),
  };
  return base64Url(new TextEncoder().encode(JSON.stringify(stamp)));
}

export function getTurnkeyEvmConfig(runtime: Record<string, unknown>, payoutWallet: string): TurnkeyEvmConfig | null {
  const apiPublicKey = String(runtime.TURNKEY_API_PUBLIC_KEY ?? "").trim().toLowerCase();
  const apiPrivateKey = String(runtime.TURNKEY_API_PRIVATE_KEY ?? "").trim().toLowerCase();
  const organizationId = String(runtime.TURNKEY_ORGANIZATION_ID ?? "").trim();
  const signWith = String(runtime.TURNKEY_SIGN_WITH ?? payoutWallet).trim();
  const apiUrl = String(runtime.TURNKEY_API_URL ?? TURNKEY_DEFAULT_API_URL).trim().replace(/\/+$/, "");
  if (!apiPublicKey && !apiPrivateKey && !organizationId) return null;
  if (!/^(?:02|03)[0-9a-f]{64}$/.test(apiPublicKey)
    || !/^[0-9a-f]{64}$/.test(apiPrivateKey)
    || !organizationId
    || signWith.toLowerCase() !== payoutWallet.toLowerCase()) {
    throw new Error("TURNKEY_EVM_CONFIGURATION_INVALID");
  }
  let url: URL;
  try { url = new URL(apiUrl); } catch { throw new Error("TURNKEY_EVM_API_URL_INVALID"); }
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/") {
    throw new Error("TURNKEY_EVM_API_URL_INVALID");
  }
  return { apiPublicKey, apiPrivateKey, organizationId, signWith, apiUrl };
}

async function turnkeyRequest<T>(
  config: TurnkeyEvmConfig,
  path: string,
  payload: Record<string, unknown>,
): Promise<T> {
  const body = JSON.stringify(payload);
  const stamp = await stampRequest(body, config);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(`${config.apiUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "x-stamp": stamp,
      },
      body,
      // Never forward the Turnkey X-Stamp credential to a redirect target.
      redirect: "manual",
      signal: controller.signal,
    });
    const text = await response.text();
    let result: unknown;
    try {
      result = JSON.parse(text);
    } catch {
      if (!response.ok) throw new Error(`TURNKEY_EVM_API_${response.status}_NON_JSON_RESPONSE`);
      throw new Error("TURNKEY_EVM_INVALID_RESPONSE");
    }
    if (!response.ok) {
      const record = result && typeof result === "object" ? result as Record<string, unknown> : {};
      const nested = record.error && typeof record.error === "object"
        ? record.error as Record<string, unknown>
        : {};
      const rawCode = record.code ?? record.errorCode ?? nested.code ?? nested.errorCode;
      const rawMessage = record.message ?? nested.message ?? (typeof record.error === "string" ? record.error : "");
      const safe = (value: unknown, max: number) => String(value ?? "")
        .replace(/https?:\/\/[^\s"\'<>]+/gi, "[url]")
        .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]")
        .replace(/0x[0-9a-f]{40,}/gi, "[hex]")
        .replace(/[\r\n\t]+/g, " ")
        .replace(/[^a-zA-Z0-9 _.:/()\-]/g, "")
        .slice(0, max);
      const code = safe(rawCode, 80);
      const message = safe(rawMessage, 160);
      const detail = [code, message].filter(Boolean).join("_");
      throw new Error(`TURNKEY_EVM_API_${response.status}${detail ? `_${detail}` : ""}`);
    }
    return result as T;
  } finally {
    clearTimeout(timeout);
  }
}

type TurnkeyActivity = {
  id?: string;
  status?: string;
  result?: {
    signTransactionResult?: { signedTransaction?: string };
  };
};

type TurnkeyActivityResponse = { activity?: TurnkeyActivity };

function signedTransactionFrom(activity: TurnkeyActivity | undefined) {
  if (!activity) throw new Error("TURNKEY_EVM_ACTIVITY_MISSING");
  if (activity.status === "ACTIVITY_STATUS_CONSENSUS_NEEDED") throw new Error("TURNKEY_EVM_CONSENSUS_REQUIRED");
  if (activity.status === "ACTIVITY_STATUS_FAILED" || activity.status === "ACTIVITY_STATUS_REJECTED" || activity.status === "ACTIVITY_STATUS_DENIED") {
    throw new Error(`TURNKEY_EVM_ACTIVITY_${activity.status}`);
  }
  if (activity.status !== "ACTIVITY_STATUS_COMPLETED") return null;
  const signed = activity.result?.signTransactionResult?.signedTransaction;
  if (typeof signed !== "string" || !/^[0-9a-f]+$/i.test(signed)) throw new Error("TURNKEY_EVM_SIGNED_TRANSACTION_MISSING");
  return signed.startsWith("0x") ? signed : `0x${signed}`;
}

export async function signEvmTransactionWithTurnkey(
  config: TurnkeyEvmConfig,
  unsignedTransaction: string,
): Promise<string> {
  const unsigned = unsignedTransaction.startsWith("0x") ? unsignedTransaction.slice(2) : unsignedTransaction;
  if (!/^(?:[0-9a-f]{2})+$/i.test(unsigned)) throw new Error("TURNKEY_EVM_UNSIGNED_TRANSACTION_INVALID");
  let initial: TurnkeyActivityResponse;
  try {
    initial = await turnkeyRequest<TurnkeyActivityResponse>(config, "/public/v1/submit/sign_transaction", {
      type: "ACTIVITY_TYPE_SIGN_TRANSACTION_V2",
      timestampMs: String(Date.now()),
      organizationId: config.organizationId,
      parameters: {
        signWith: config.signWith,
        type: "TRANSACTION_TYPE_ETHEREUM",
        unsignedTransaction: unsigned,
      },
    });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    const status = /^TURNKEY_EVM_API_(4\d{2})(?:_|$)/.exec(message)?.[1];
    if (status && status !== "408" && status !== "425") {
      throw new Error("TURNKEY_EVM_SUBMIT_REJECTED_" + message);
    }
    throw new Error("TURNKEY_EVM_SUBMIT_OUTCOME_UNKNOWN");
  }
  let activity = initial.activity;
  if (!activity?.id) throw new Error("TURNKEY_EVM_SUBMIT_OUTCOME_UNKNOWN");
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const signed = signedTransactionFrom(activity);
    if (signed) return signed;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const current = await turnkeyRequest<TurnkeyActivityResponse>(config, "/public/v1/query/get_activity", {
      organizationId: config.organizationId,
      activityId: activity.id,
    });
    activity = current.activity;
    if (!activity) throw new Error("TURNKEY_EVM_SIGNING_OUTCOME_UNKNOWN");
  }
  // Do not automatically re-sign on timeout: the original signing activity may have completed.
  throw new Error("TURNKEY_EVM_SIGNING_OUTCOME_UNKNOWN");
}

function intBytes(value: bigint) {
  if (value < 0n) throw new Error("EVM_RLP_NEGATIVE_INTEGER");
  if (value === 0n) return new Uint8Array();
  let hex = value.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  return hexBytes(hex);
}

function lengthPrefix(length: number, offset: number) {
  if (length < 56) return new Uint8Array([offset + length]);
  const lengthBytes = intBytes(BigInt(length));
  return new Uint8Array([offset + 55 + lengthBytes.length, ...lengthBytes]);
}

function concatBytes(parts: Uint8Array[]) {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function rlpBytes(value: Uint8Array) {
  if (value.length === 1 && value[0]! < 0x80) return value;
  return concatBytes([lengthPrefix(value.length, 0x80), value]);
}

function rlpList(items: Uint8Array[]) {
  const payload = concatBytes(items.map(rlpBytes));
  return concatBytes([lengthPrefix(payload.length, 0xc0), payload]);
}

export function encodeUnsignedEip155Transaction(input: {
  nonce: bigint;
  gasPrice: bigint;
  gasLimit: bigint;
  to: string;
  value: bigint;
  data: string;
  chainId: bigint;
}) {
  if (!/^0x[0-9a-f]{40}$/i.test(input.to)) throw new Error("EVM_TRANSACTION_RECIPIENT_INVALID");
  if (!/^0x(?:[0-9a-f]{2})*$/i.test(input.data)) throw new Error("EVM_TRANSACTION_DATA_INVALID");
  return `0x${hexString(rlpList([
    intBytes(input.nonce),
    intBytes(input.gasPrice),
    intBytes(input.gasLimit),
    hexBytes(input.to),
    intBytes(input.value),
    input.data === "0x" ? new Uint8Array() : hexBytes(input.data),
    intBytes(input.chainId),
    new Uint8Array(),
    new Uint8Array(),
  ]))}`;
}

type RlpValue = Uint8Array | RlpValue[];

function readRlpLength(bytes: Uint8Array, offset: number, lengthOfLength: number) {
  if (lengthOfLength < 1 || lengthOfLength > 4 || offset + lengthOfLength > bytes.length || bytes[offset] === 0) {
    throw new Error("TURNKEY_EVM_RLP_INVALID");
  }
  let length = 0;
  for (let index = 0; index < lengthOfLength; index += 1) {
    length = length * 256 + bytes[offset + index]!;
  }
  if (!Number.isSafeInteger(length) || length < 56) throw new Error("TURNKEY_EVM_RLP_INVALID");
  return length;
}

function decodeRlpAt(bytes: Uint8Array, offset: number, depth = 0): { value: RlpValue; nextOffset: number } {
  if (offset >= bytes.length || depth > 2) throw new Error("TURNKEY_EVM_RLP_INVALID");
  const prefix = bytes[offset]!;
  if (prefix <= 0x7f) return { value: bytes.slice(offset, offset + 1), nextOffset: offset + 1 };

  if (prefix <= 0xb7) {
    const length = prefix - 0x80;
    const start = offset + 1;
    const end = start + length;
    if (end > bytes.length || (length === 1 && bytes[start]! <= 0x7f)) {
      throw new Error("TURNKEY_EVM_RLP_INVALID");
    }
    return { value: bytes.slice(start, end), nextOffset: end };
  }

  if (prefix <= 0xbf) {
    const lengthOfLength = prefix - 0xb7;
    const lengthOffset = offset + 1;
    const length = readRlpLength(bytes, lengthOffset, lengthOfLength);
    const start = lengthOffset + lengthOfLength;
    const end = start + length;
    if (end > bytes.length) throw new Error("TURNKEY_EVM_RLP_INVALID");
    return { value: bytes.slice(start, end), nextOffset: end };
  }

  let start: number;
  let end: number;
  if (prefix <= 0xf7) {
    const length = prefix - 0xc0;
    start = offset + 1;
    end = start + length;
  } else {
    const lengthOfLength = prefix - 0xf7;
    const lengthOffset = offset + 1;
    const length = readRlpLength(bytes, lengthOffset, lengthOfLength);
    start = lengthOffset + lengthOfLength;
    end = start + length;
  }
  if (end > bytes.length) throw new Error("TURNKEY_EVM_RLP_INVALID");
  const values: RlpValue[] = [];
  let cursor = start;
  while (cursor < end) {
    const child = decodeRlpAt(bytes, cursor, depth + 1);
    if (child.nextOffset <= cursor || child.nextOffset > end) throw new Error("TURNKEY_EVM_RLP_INVALID");
    values.push(child.value);
    cursor = child.nextOffset;
  }
  if (cursor !== end) throw new Error("TURNKEY_EVM_RLP_INVALID");
  return { value: values, nextOffset: end };
}

function decodeLegacyTransactionFields(value: string): Uint8Array[] {
  const bytes = hexBytes(value);
  if (bytes.length > 4096) throw new Error("TURNKEY_EVM_RLP_INVALID");
  const decoded = decodeRlpAt(bytes, 0);
  if (decoded.nextOffset !== bytes.length || !Array.isArray(decoded.value) || decoded.value.length !== 9) {
    throw new Error("TURNKEY_EVM_RLP_INVALID");
  }
  if (decoded.value.some((field) => !(field instanceof Uint8Array))) {
    throw new Error("TURNKEY_EVM_RLP_INVALID");
  }
  return decoded.value as Uint8Array[];
}

function rlpInteger(bytes: Uint8Array) {
  if (bytes.length > 32 || (bytes.length > 0 && bytes[0] === 0)) {
    throw new Error("TURNKEY_EVM_RLP_INTEGER_INVALID");
  }
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value;
}

function sameBytes(left: Uint8Array, right: Uint8Array) {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

const SECP256K1_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/**
 * Ensures Turnkey's signed legacy EIP-155 transaction preserves every unsigned
 * transaction field, is signed for the expected chain, and has non-zero
 * in-range low-s signature scalars. Turnkey's signWith setting remains the
 * signer identity control; this parser does not independently recover a sender.
 * It intentionally fails closed for typed transactions: Sparkpay constructs
 * legacy EIP-155 transactions only.
 */
export function assertSignedEip155TransactionMatchesUnsigned(
  unsignedTransaction: string,
  signedTransaction: string,
  expectedChainId: bigint,
) {
  let unsignedFields: Uint8Array[];
  let signedFields: Uint8Array[];
  try {
    unsignedFields = decodeLegacyTransactionFields(unsignedTransaction);
    signedFields = decodeLegacyTransactionFields(signedTransaction);
  } catch {
    throw new Error("TURNKEY_EVM_SIGNED_TRANSACTION_INVALID");
  }

  for (let index = 0; index < 6; index += 1) {
    if (!sameBytes(unsignedFields[index]!, signedFields[index]!)) {
      throw new Error("TURNKEY_EVM_SIGNED_TRANSACTION_MISMATCH");
    }
  }

  try {
    const unsignedChainId = rlpInteger(unsignedFields[6]!);
    const emptyUnsignedSignature = unsignedFields[7]!.length === 0 && unsignedFields[8]!.length === 0;
    const v = rlpInteger(signedFields[6]!);
    const r = rlpInteger(signedFields[7]!);
    const s = rlpInteger(signedFields[8]!);
    if (
      expectedChainId <= 0n
      || unsignedChainId !== expectedChainId
      || !emptyUnsignedSignature
      || v < 35n
      || (v - 35n) / 2n !== expectedChainId
      || (v - 35n) % 2n > 1n
      || r <= 0n || r >= SECP256K1_ORDER
      || s <= 0n || s > SECP256K1_ORDER / 2n
    ) {
      throw new Error("TURNKEY_EVM_SIGNED_TRANSACTION_MISMATCH");
    }
  } catch {
    throw new Error("TURNKEY_EVM_SIGNED_TRANSACTION_INVALID");
  }
}

export function encodeErc20TransferCalldata(recipient: string, amount: bigint) {
  if (!/^0x[0-9a-f]{40}$/i.test(recipient) || amount <= 0n || amount >= 1n << 256n) {
    throw new Error("EVM_ERC20_TRANSFER_INPUT_INVALID");
  }
  return `0xa9059cbb${recipient.slice(2).toLowerCase().padStart(64, "0")}${amount.toString(16).padStart(64, "0")}`;
}
