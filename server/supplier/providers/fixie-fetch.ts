import axios, { type AxiosRequestConfig, type AxiosResponse } from "axios";
import { isIP } from "node:net";

/**
 * Axios' Node HTTP adapter supports Fixie's HTTP CONNECT proxy in Cloudflare
 * Workers' nodejs_compat runtime. Pin the adapter explicitly: the Fetch adapter
 * does not implement Axios' per-request proxy configuration.
 *
 * Keep the proxy URL in a Worker Secret. Never log it or expose it to callers.
 */
type ProxyRequest = (
  config: AxiosRequestConfig<ArrayBuffer>,
) => Promise<AxiosResponse<ArrayBuffer>>;

function parseFixieProxy(proxyUrl: string) {
  let parsed: URL;
  try {
    parsed = new URL(proxyUrl);
  } catch {
    throw new Error("fixie_proxy_url_invalid");
  }

  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !parsed.hostname ||
    !parsed.username ||
    !parsed.password ||
    (parsed.pathname !== "/" && parsed.pathname !== "") ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error("fixie_proxy_url_invalid");
  }

  // Fixie's TLS proxy certificate is issued to its DNS hostname. Passing a
  // resolved IP address as the HTTPS proxy host causes Node TLS SNI validation
  // to fail (ERR_INVALID_ARG_VALUE) before the request reaches Fixie.
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (parsed.protocol === "https:" && isIP(hostname) !== 0) {
    throw new Error("fixie_https_proxy_requires_hostname");
  }

  let username: string;
  let password: string;
  try {
    username = decodeURIComponent(parsed.username);
    password = decodeURIComponent(parsed.password);
  } catch {
    throw new Error("fixie_proxy_credentials_invalid");
  }

  return {
    protocol: parsed.protocol.slice(0, -1),
    host: parsed.hostname,
    port: Number(parsed.port) || (parsed.protocol === "https:" ? 443 : 80),
    auth: { username, password },
  } as const;
}

/**
 * Fetch-compatible transport used only by the MooGold adapter.
 *
 * It deliberately has no direct-fetch fallback: a proxy failure must not
 * cause a request to leave through an unapproved Cloudflare egress address.
 */
export function createFixieFetch(
  proxyUrl: string,
  request: ProxyRequest = axios.request.bind(axios) as unknown as ProxyRequest,
): typeof fetch {
  const proxy = parseFixieProxy(proxyUrl);

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const source = input instanceof Request ? input : new Request(input, init);
    const outgoing = input instanceof Request && init ? new Request(input, init) : source;
    const method = outgoing.method.toUpperCase();
    const body = method === "GET" || method === "HEAD"
      ? undefined
      : await outgoing.arrayBuffer();

    // Cloudflare's Fetch AbortSignal is not passed into Node's HTTP adapter.
    // Use Axios' own cancellation token bridge instead; Axios can then cancel
    // the in-flight request without crossing Worker/Node AbortSignal realms.
    const cancellation = axios.CancelToken.source();
    const cancelOnAbort = () => {
      const reason = outgoing.signal.reason;
      cancellation.cancel(reason instanceof Error ? reason.message : "Request aborted");
    };
    if (outgoing.signal.aborted) {
      cancelOnAbort();
    } else {
      outgoing.signal.addEventListener("abort", cancelOnAbort, { once: true });
    }

    let response: AxiosResponse<ArrayBuffer>;
    try {
      response = await request({
        adapter: "http",
        url: outgoing.url,
        method,
        headers: Object.fromEntries(outgoing.headers.entries()),
        data: body,
        responseType: "arraybuffer",
        validateStatus: () => true,
        maxRedirects: 0,
        timeout: 30_000,
        cancelToken: cancellation.token,
        proxy,
      });
    } catch (cause) {
      const error = cause as { code?: unknown; message?: unknown };
      const code = typeof error?.code === "string" ? error.code : "network_error";
      const message = typeof error?.message === "string" ? error.message : "";

      if (outgoing.signal.aborted) {
        const reason = outgoing.signal.reason;
        if (reason instanceof Error && reason.name === "TimeoutError") {
          throw new DOMException("Fixie proxy request timed out", "TimeoutError");
        }
        throw new DOMException("Fixie proxy request was aborted", "AbortError");
      }
      if (
        code === "ERR_INVALID_ARG_VALUE" &&
        /servername.*IP address|TLS ServerName.*IP address/i.test(message)
      ) {
        throw new Error("fixie_https_proxy_requires_hostname");
      }
      if (code === "ECONNABORTED" || code === "ETIMEDOUT") {
        throw new DOMException("Fixie proxy request timed out", "TimeoutError");
      }
      if (axios.isCancel(cause)) {
        throw new DOMException("Fixie proxy request was aborted", "AbortError");
      }
      // Do not forward Axios' raw message: it can contain proxy details.
      throw new Error(`fixie_proxy_request_failed:${code}`);
    } finally {
      outgoing.signal.removeEventListener("abort", cancelOnAbort);
    }

    const headers = new Headers();
    for (const [name, value] of Object.entries(response.headers ?? {})) {
      if (value == null) continue;
      if (Array.isArray(value)) {
        for (const item of value) headers.append(name, String(item));
      } else if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        headers.set(name, String(value));
      }
    }

    const status = response.status;
    const noBody = method === "HEAD" || status === 204 || status === 205 || status === 304;
    return new Response(noBody ? null : response.data, {
      status,
      statusText: response.statusText || undefined,
      headers,
    });
  };
}
