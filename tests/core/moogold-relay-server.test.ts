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

  test("refuses to create a production handler without a proxy", () => {
    expect(() => createRelayHandler({ secret })).toThrow("Fixie proxy agent is required");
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
