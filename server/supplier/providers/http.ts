import { SupplierDomainError } from "../error";

const MAX_RESPONSE_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;

function describeFetchCause(cause: unknown): { name: string; detail: string; timedOut: boolean } {
  const name = cause instanceof Error && cause.name ? cause.name : "UnknownError";
  const parts: string[] = [];
  let timedOut = name === "TimeoutError" || name === "AbortError";
  let current: unknown = cause;

  for (let depth = 0; depth < 3 && current != null; depth += 1) {
    if (typeof current === "string") {
      parts.push(current);
      break;
    }
    if (typeof current !== "object") break;

    const record = current as Record<string, unknown>;
    const code =
      typeof record.code === "string" || typeof record.code === "number"
        ? String(record.code)
        : "";
    const message = typeof record.message === "string" ? record.message.trim() : "";
    const nestedName = typeof record.name === "string" ? record.name : "";
    if (
      nestedName === "TimeoutError" ||
      nestedName === "AbortError" ||
      /timeout|timed out|deadline exceeded/i.test(code) ||
      /timeout|timed out|deadline exceeded/i.test(message)
    ) timedOut = true;
    const part = [code, message].filter(Boolean).join(": ");
    if (part && !parts.includes(part)) parts.push(part);
    current = record.cause;
  }

  const detail = parts
    .join(" <- ")
    .replace(/https?:\/\/[^\s"']+/gi, "[url]")
    .replace(/\b(authorization|auth|secret|partner_?id|api[_-]?key)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1=[redacted]")
    .replace(/\s+/g, " ")
    .slice(0, 240);

  return { name, detail, timedOut };
}

type SupplierFetchOptions = {
  validateDestination?: boolean;
  maxResponseBytes?: number;
  /** Safe endpoint label for actionable diagnostics; never includes credentials. */
  context?: string;
};

export async function supplierFetchJson(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
  options: SupplierFetchOptions = {},
): Promise<{ status: number; body: unknown }> {
  const destination = new URL(url);
  if (destination.protocol !== "http:" && destination.protocol !== "https:") {
    throw new SupplierDomainError("supplier_destination_rejected", 400, "Supplier destination is not allowed");
  }
  const context = options.context ?? "Supplier";
  let response: Response;
  try {
    response = await fetcher(url, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (cause) {
    const fetchCause = describeFetchCause(cause);
    const timedOut = fetchCause.timedOut;
    throw new SupplierDomainError(
      timedOut ? "supplier_request_timeout" : "supplier_network_error",
      timedOut ? 504 : 502,
      timedOut
        ? `${context} timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds`
        : `${context} network request failed (${fetchCause.name}${fetchCause.detail ? `: ${fetchCause.detail}` : ""})`,
    );
  }
  if (response.status >= 300 && response.status < 400) {
    throw new SupplierDomainError("supplier_redirect_rejected", 502, "Supplier redirects are not allowed");
  }
  const maxResponseBytes = options.maxResponseBytes ?? MAX_RESPONSE_BYTES;
  const contentLength = response.headers.get("content-length");
  const declaredBytes = contentLength ? Number(contentLength) : NaN;
  if (Number.isFinite(declaredBytes) && declaredBytes > maxResponseBytes) {
    throw new SupplierDomainError(
      "supplier_response_too_large",
      502,
      `${context} response is too large (${declaredBytes} bytes; limit ${maxResponseBytes} bytes)`,
    );
  }

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (cause) {
    const causeName = cause instanceof Error && cause.name ? cause.name : "UnknownError";
    throw new SupplierDomainError(
      "supplier_response_read_failed",
      502,
      `${context} response body read failed (${causeName})`,
    );
  }
  if (bytes.byteLength > maxResponseBytes) {
    throw new SupplierDomainError(
      "supplier_response_too_large",
      502,
      `${context} response is too large (${bytes.byteLength} bytes; limit ${maxResponseBytes} bytes)`,
    );
  }

  try {
    return { status: response.status, body: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    const contentType = response.headers.get("content-type")?.split(";")[0]?.trim() || "unknown content type";
    if (response.status === 429) {
      throw new SupplierDomainError(
        "supplier_rate_limited",
        429,
        `${context} was rate limited (HTTP 429; ${contentType})`,
      );
    }
    if (response.status >= 500) {
      throw new SupplierDomainError(
        "supplier_upstream_error",
        response.status,
        `${context} returned a server error (HTTP ${response.status}; ${contentType})`,
      );
    }
    // A non-JSON 401/403 may be a WAF or edge block page, not rejected API
    // credentials. Only classify structured JSON auth errors as account failures.
    throw new SupplierDomainError(
      "supplier_response_not_json",
      502,
      `${context} returned non-JSON content (HTTP ${response.status}; ${contentType})`,
    );
  }
}
