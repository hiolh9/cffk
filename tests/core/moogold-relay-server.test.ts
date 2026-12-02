// @ts-expect-error Bun globals are intentionally omitted from project types.
import { describe, expect, test } from "bun:test";
import { createRelayHandler, validateFixieProxyUrl } from "../../infra/moogold-relay/server.mjs";
const secret = "test-secret-with-at-least-32-characters";

describe("MooGold relay server", () => {
  test("requires an HTTPS Fixie proxy on port 443", () => {
    expect(() => validateFixieProxyUrl(undefined)).toThrow("FIXIE_URL is required");
    expect(() => validateFixieProxyUrl("http://proxy.example:443")).toThrow("HTTPS proxy URL");
    expect(() => validateFixieProxyUrl("https://proxy.example:8443")).toThrow("port 443");
    const parsed = validateFixieProxyUrl("https://fixie-user:fixie-pass@proxy.example:443");
    expect(parsed.protocol).toBe("https:");
    expect(parsed.hostname).toBe("proxy.example");
    expect(parsed.username).toBe("fixie-user");
  });

  test("requires an explicit upstream transport implementation", () => {
    expect(() => createRelayHandler({ secret })).toThrow("A configured MooGold upstream fetch implementation is required");
  });

  test("verifies signed request and pins upstream to moogold.com", async () => {
    let target = "";
    const handler = createRelayHandler({
      secret,
      fetchImpl: async (u) => {
        target = String(u);
        return new Response('{"balance":"5.00"}', { headers: { "content-type": "application/json" } });
      },
      now: () => 1700000000000,
    });
    const body = '{"path":"user/balance"}', ts = "1700000000", nonce = "0123456789abcdef0123456789abcdef";
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
    const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signed = [ts, nonce, "/wp-json/v1/api/user/balance", digest].join("\n");
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signed));
    const signature = Array.from(new Uint8Array(sig), b => b.toString(16).padStart(2, "0")).join("");
    const r = await handler(new Request("https://relay.example/relay", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-moogold-path": "user/balance",
        "x-relay-timestamp": ts,
        "x-relay-nonce": nonce,
        "x-relay-signature": signature,
        authorization: "Basic abc",
        auth: "supplier-sig",
        timestamp: ts,
      },
      body,
    }));
    expect(r.status).toBe(200);
    expect(target).toBe("https://moogold.com/wp-json/v1/api/user/balance");
    await expect(r.json()).resolves.toEqual({ balance: "5.00" });
  });

  test("identifies an upstream 403 and logs safe relay stages", async () => {
    const events = [];
    const logger = {
      info: line => events.push(JSON.parse(line)),
      error: line => events.push(JSON.parse(line)),
    };
    const handler = createRelayHandler({
      secret,
      logger,
      fetchImpl: async () => new Response("<html>Forbidden</html>", {
        status: 403,
        headers: {
          "content-type": "text/html",
          "server": "cloudflare",
          "cf-ray": "test-ray-id",
        },
      }),
      now: () => 1700000000000,
    });
    const body = '{"path":"user/balance"}', ts = "1700000000", nonce = "fedcba9876543210fedcba9876543210";
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
    const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signed = [ts, nonce, "/wp-json/v1/api/user/balance", digest].join("\n");
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signed));
    const signature = Array.from(new Uint8Array(sig), b => b.toString(16).padStart(2, "0")).join("");
    const response = await handler(new Request("https://relay.example/relay", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-moogold-path": "user/balance",
        "x-relay-timestamp": ts,
        "x-relay-nonce": nonce,
        "x-relay-signature": signature,
        authorization: "Basic sensitive-auth-value",
        auth: "sensitive-supplier-signature",
        timestamp: ts,
      },
      body,
    }));

    expect(response.status).toBe(403);
    expect(response.headers.get("x-relay-response-source")).toBe("moogold-upstream");
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(events.map(event => event.event)).toEqual([
      "relay_auth_passed",
      "moogold_upstream_request_started",
      "moogold_upstream_response",
    ]);
    expect(events[2]).toMatchObject({
      status: 403,
      contentType: "text/html",
      upstreamServer: "cloudflare",
      cfRay: "test-ray-id",
    });
    const serializedLogs = JSON.stringify(events);
    expect(serializedLogs).not.toContain(secret);
    expect(serializedLogs).not.toContain("sensitive-auth-value");
    expect(serializedLogs).not.toContain("sensitive-supplier-signature");
  });

  test("rejects arbitrary caller-selected path", async () => {
    const h = createRelayHandler({ secret, fetchImpl: async () => new Response("unexpected") });
    const r = await h(new Request("https://relay.example/relay", {
      method: "POST",
      headers: { "content-type": "application/json", "x-moogold-path": "https://evil.test" },
      body: "{}",
    }));
    expect(r.status).toBe(400);
  });
});
