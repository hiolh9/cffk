import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const ORIGIN = "https://moogold.com", PREFIX = "/wp-json/v1/api/";
const PATH_RE = /^(?:product|order|user)\/[a-z0-9_]+$/i;
const MAX_BODY = 256 * 1024, MAX_NONCES = 10000, NONCE_TTL = 120000;

const json = (status, value) => new Response(JSON.stringify(value), {
  status, headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-relay-response-source": "relay",
  },
});
const logEvent = (logger, level, event, fields = {}) => {
  try {
    const write = logger?.[level];
    if (typeof write === "function") write.call(logger, JSON.stringify({ event, ...fields }));
  } catch {
    // Diagnostics must never change request handling.
  }
};
const errorMetadata = error => ({
  errorName: typeof error?.name === "string" ? error.name.slice(0, 64) : "Error",
  ...(typeof error?.code === "string" ? { errorCode: error.code.slice(0, 64) } : {}),
  ...(typeof error?.cause?.code === "string" ? { causeCode: error.cause.code.slice(0, 64) } : {}),
});
const safeHeader = (headers, name) => {
  const value = headers?.get?.(name);
  return typeof value === "string" ? value.slice(0, 160) : undefined;
};
const validHex = value => /^[a-f0-9]{64}$/i.test(value);
const equalHex = (a, b) => validHex(a) && validHex(b) && timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));

export function validateFixieProxyUrl(proxyUrl) {
  if (typeof proxyUrl !== "string" || !proxyUrl.trim()) {
    throw new Error("FIXIE_URL is required; refusing direct MooGold egress");
  }
  let parsed;
  try { parsed = new URL(proxyUrl); } catch { throw new Error("FIXIE_URL must be a valid HTTPS proxy URL"); }
  if (parsed.protocol !== "https:" || (parsed.port && parsed.port !== "443") ||
      !parsed.hostname || parsed.pathname !== "/" || parsed.search || parsed.hash) {
    throw new Error("FIXIE_URL must be an HTTPS proxy URL on port 443");
  }
  return parsed;
}

export function createRelayHandler({ secret, fetchImpl, proxyAgent, now = () => Date.now(), nonces = new Map(), logger = console }) {
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) throw new Error("RELAY_SECRET must contain at least 32 bytes");
  if (typeof fetchImpl !== "function") throw new Error("A configured MooGold upstream fetch implementation is required");
  const upstreamFetch = fetchImpl;

  return async request => {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") return new Response("ok", { headers: { "cache-control": "no-store" } });
    if (url.pathname !== "/relay" || request.method !== "POST") return json(404, { error: "not_found" });
    if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") || "")) return json(415, { error: "content_type_required" });
    const path = request.headers.get("x-moogold-path") || "";
    if (!PATH_RE.test(path)) return json(400, { error: "target_path_rejected" });
    const timestamp = request.headers.get("x-relay-timestamp") || "";
    const nonce = request.headers.get("x-relay-nonce") || "";
    const signature = request.headers.get("x-relay-signature") || "";
    if (!/^\d{10}$/.test(timestamp) || !/^[a-f0-9]{32}$/i.test(nonce)) return json(401, { error: "relay_auth_invalid" });
    const time = now();
    if (Math.abs(Math.floor(time / 1000) - Number(timestamp)) > 60) return json(401, { error: "relay_auth_expired" });
    for (const [key, expiry] of nonces) if (expiry <= time) nonces.delete(key);
    if (nonces.has(nonce)) return json(409, { error: "relay_replay_rejected" });
    if (nonces.size >= MAX_NONCES) return json(503, { error: "relay_busy" });
    if (Number(request.headers.get("content-length") || 0) > MAX_BODY) return json(413, { error: "request_too_large" });
    const body = await request.arrayBuffer();
    if (body.byteLength > MAX_BODY) return json(413, { error: "request_too_large" });
    let payload;
    try { payload = JSON.parse(Buffer.from(body).toString("utf8")); } catch { return json(400, { error: "invalid_json" }); }
    if (!payload || payload.path !== path) return json(400, { error: "payload_path_mismatch" });
    const digest = createHash("sha256").update(Buffer.from(body)).digest("hex");
    const expected = createHmac("sha256", secret).update([timestamp, nonce, PREFIX + path, digest].join("\n")).digest("hex");
    if (!equalHex(signature, expected)) return json(401, { error: "relay_auth_invalid" });
    const headers = new Headers();
    for (const name of ["authorization", "auth", "timestamp", "content-type"]) {
      const value = request.headers.get(name); if (value) headers.set(name, value);
    }
    if (!headers.has("authorization") || !headers.has("auth") || !headers.has("timestamp")) return json(400, { error: "moogold_auth_headers_missing" });
    logEvent(logger, "info", "relay_auth_passed", { path });
    nonces.set(nonce, time + NONCE_TTL);
    let upstream;
    logEvent(logger, "info", "moogold_upstream_request_started", { path, method: "POST" });
    try {
      upstream = await upstreamFetch(ORIGIN + PREFIX + path, {
        method: "POST", headers, body, redirect: "manual", signal: AbortSignal.timeout(28000),
      });
    } catch (error) {
      logEvent(logger, "error", "moogold_upstream_fetch_error", { path, ...errorMetadata(error) });
      return json(502, { error: "moogold_upstream_unavailable" });
    }
    const contentType = safeHeader(upstream.headers, "content-type");
    logEvent(logger, "info", "moogold_upstream_response", {
      path,
      status: upstream.status,
      ...(contentType ? { contentType } : {}),
      ...(safeHeader(upstream.headers, "server") ? { upstreamServer: safeHeader(upstream.headers, "server") } : {}),
      ...(safeHeader(upstream.headers, "cf-ray") ? { cfRay: safeHeader(upstream.headers, "cf-ray") } : {}),
      ...(safeHeader(upstream.headers, "via") ? { via: safeHeader(upstream.headers, "via") } : {}),
    });
    const responseHeaders = new Headers({
      "cache-control": "no-store",
      "x-relay-response-source": "moogold-upstream",
    });
    if (contentType) responseHeaders.set("content-type", contentType);
    return new Response(await upstream.arrayBuffer(), { status: upstream.status, headers: responseHeaders });
  };
}

export async function startServer({
  port = Number(process.env.PORT || 8080),
  host = process.env.HOST || "0.0.0.0",
  secret = process.env.RELAY_SECRET,
  proxyUrl = process.env.FIXIE_URL,
  egressMode = process.env.EGRESS_MODE || "fixie",
} = {}) {
  // Egress is explicit: legacy Fixie mode or GCP direct IPv6. Never silently
  // fall back from a failed proxy to an unproxied request.
  const { Agent, ProxyAgent, fetch: undiciFetch } = await import("undici");
  let dispatcher;
  let fetchImpl;
  if (egressMode === "fixie") {
    const parsedProxyUrl = validateFixieProxyUrl(proxyUrl);
    dispatcher = new ProxyAgent(parsedProxyUrl);
    fetchImpl = (url, options) => undiciFetch(url, { ...options, dispatcher });
  } else if (egressMode === "direct-ipv6") {
    if (proxyUrl) throw new Error("FIXIE_URL must not be set in direct-ipv6 mode");
    dispatcher = new Agent({ connect: { family: 6 } });
    fetchImpl = (url, options) => undiciFetch(url, { ...options, dispatcher });
  } else {
    throw new Error("EGRESS_MODE must be either fixie or direct-ipv6");
  }
  const handler = createRelayHandler({ secret, fetchImpl });
  const server = createServer(async (incoming, outgoing) => {
    let stage = "read_request";
    const method = incoming.method || "GET";
    let requestPath = "/";
    try {
      requestPath = new URL(incoming.url || "/", "http://localhost").pathname;
      const chunks = []; let size = 0;
      for await (const chunk of incoming) {
        size += chunk.length;
        if (size > MAX_BODY) { outgoing.writeHead(413, { "content-type": "application/json" }); outgoing.end('{"error":"request_too_large"}'); return; }
        chunks.push(chunk);
      }
      stage = "build_request";
      const headers = new Headers();
      for (const name of ["content-type", "x-moogold-path", "x-relay-timestamp", "x-relay-nonce", "x-relay-signature", "authorization", "auth", "timestamp"]) {
        const value = incoming.headers[name]; if (typeof value === "string") headers.set(name, value);
      }
      const init = { method, headers };
      if (method !== "GET" && method !== "HEAD") init.body = Buffer.concat(chunks);
      const request = new Request(new URL(incoming.url || "/", `http://${incoming.headers.host || "localhost"}`), init);
      stage = "handle_request";
      const response = await handler(request);
      stage = "write_response";
      outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      logEvent(console, "error", "relay_http_server_error", {
        stage,
        method,
        path: requestPath,
        ...errorMetadata(error),
      });
      outgoing.writeHead(500, {
        "content-type": "application/json",
        "cache-control": "no-store",
        "x-relay-response-source": "relay",
      });
      outgoing.end('{"error":"internal_error"}');
    }
  });
  server.on("close", () => { void dispatcher.close(); });
  server.listen(port, host); return server;
}
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  startServer().catch(error => {
    logEvent(console, "error", "relay_startup_error", errorMetadata(error));
    process.exitCode = 1;
  });
}
