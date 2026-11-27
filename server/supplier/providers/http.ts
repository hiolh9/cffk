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
  let response: Response;
  try {
    response = await fetcher(url, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new SupplierDomainError("supplier_request_uncertain", 502, "Supplier request outcome is uncertain");
  }
  if (response.status >= 300 && response.status < 400) {
    throw new SupplierDomainError("supplier_redirect_rejected", 502, "Supplier redirects are not allowed");
  }

  const context = options.context ?? "Supplier";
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

  const bytes = new Uint8Array(await response.arrayBuffer());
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
        "supplier_request_uncertain",
        502,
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
