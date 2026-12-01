const ORIGIN = "https://moogold.com";
const PREFIX = "/wp-json/v1/api/";
const PATH_RE = /^\/wp-json\/v1\/api\/(?:product|order|user)\/[a-z0-9_]+$/i;
const enc = new TextEncoder();

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function parseRelayUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("moogold_relay_url_invalid"); }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.search || url.hash || url.pathname !== "/relay") {
    throw new Error("moogold_relay_url_invalid");
  }
  return url.toString();
}

/** Fetch-compatible signed relay transport. There is no direct-fetch fallback. */
export function createMoogoldRelayFetch(
  relayUrl: string,
  relaySecret: string,
  fetchImpl: typeof fetch = fetch,
): typeof fetch {
  const endpoint = parseRelayUrl(relayUrl);
  if (relaySecret.trim().length < 32) throw new Error("moogold_relay_secret_invalid");
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const target = new URL(request.url);
    if (target.origin !== ORIGIN || target.search || target.hash || !PATH_RE.test(target.pathname)) {
      throw new Error("moogold_relay_target_rejected");
    }
    if (request.method !== "POST") throw new Error("moogold_relay_method_rejected");
    const path = target.pathname.slice(PREFIX.length);
    const body = await request.arrayBuffer();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = crypto.randomUUID().replaceAll("-", "");
    const bodyHash = hex(await crypto.subtle.digest("SHA-256", body));
    const key = await crypto.subtle.importKey("raw", enc.encode(relaySecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = hex(await crypto.subtle.sign(
      "HMAC",
      key,
      enc.encode([timestamp, nonce, target.pathname, bodyHash].join("\n")),
    ));
    const headers = new Headers({
      "content-type": request.headers.get("content-type") || "application/json",
      "x-moogold-path": path,
      "x-relay-timestamp": timestamp,
      "x-relay-nonce": nonce,
      "x-relay-signature": signature,
    });
    for (const name of ["authorization", "auth", "timestamp"]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    let response: Response;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers,
        body,
        redirect: "manual",
        signal: request.signal,
      });
    } catch {
      throw new Error("moogold_relay_request_failed");
    }
    const responseHeaders = new Headers({ "cache-control": "no-store" });
    const contentType = response.headers.get("content-type");
    if (contentType) responseHeaders.set("content-type", contentType);
    return new Response([204, 205, 304].includes(response.status) ? null : await response.arrayBuffer(), {
      status: response.status,
      headers: responseHeaders,
    });
  };
}
