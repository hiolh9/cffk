import { SupplierDomainError } from "../error";

const MAX_RESPONSE_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;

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
    const causeName = cause instanceof Error && cause.name ? cause.name : "UnknownError";
    const causeMessage = cause instanceof Error && cause.message
      ? cause.message.replace(/[\\r\\n\\t]+/g, " ").slice(0, 180)
      : "No additional error details";
    const timedOut = causeName === "TimeoutError" || causeName === "AbortError";
    throw new SupplierDomainError(
      timedOut ? "supplier_request_timeout" : "supplier_network_error",
      timedOut ? 504 : 502,
      timedOut
        ? `${context} timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds (${causeName}: ${causeMessage})`
        : `${context} network request failed (${causeName}: ${causeMessage})`,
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
