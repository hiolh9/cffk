// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import type { AxiosRequestConfig, AxiosResponse } from "axios";
import { createFixieFetch } from "../../server/supplier/providers/fixie-fetch";

function axiosResponse(
  data: ArrayBuffer,
  status = 200,
  headers: Record<string, string> = { "content-type": "application/json" },
): AxiosResponse<ArrayBuffer> {
  return {
    data,
    status,
    statusText: "OK",
    headers,
    config: {} as AxiosRequestConfig,
  } as AxiosResponse<ArrayBuffer>;
}

describe("Fixie fetch transport", () => {
  test("routes HTTPS requests through the configured TLS proxy using the Node HTTP adapter", async () => {
    let captured: AxiosRequestConfig<ArrayBuffer> | undefined;
    const payload = new TextEncoder().encode('{"balance":"12.34"}');
    const bytes = new ArrayBuffer(payload.byteLength);
    new Uint8Array(bytes).set(payload);
    const fetcher = createFixieFetch(
      "https://proxy-user:proxy-pass@proxy.example.usefixie.com:443",
      async (config) => {
        captured = config;
        return axiosResponse(bytes);
      },
    );

    const response = await fetcher("https://moogold.example/wp-json/v1/api/user/balance", {
      method: "POST",
      headers: { "content-type": "application/json", timestamp: "123" },
      body: JSON.stringify({ path: "user/balance" }),
    });

    expect(captured?.adapter).toBe("http");
    expect(captured?.signal).toBeUndefined();
    expect(captured?.cancelToken).toBeDefined();
    expect(captured?.proxy).toEqual({
      protocol: "https",
      host: "proxy.example.usefixie.com",
      port: 443,
      auth: { username: "proxy-user", password: "proxy-pass" },
    });
    expect(captured?.url).toBe("https://moogold.example/wp-json/v1/api/user/balance");
    expect(captured?.method).toBe("POST");
    expect(captured?.headers).toMatchObject({ timestamp: "123" });
    expect(new TextDecoder().decode(captured?.data as ArrayBuffer)).toBe('{"path":"user/balance"}');
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ balance: "12.34" });
  });

  test("supports an HTTP proxy URL and applies the default proxy port", async () => {
    let captured: AxiosRequestConfig<ArrayBuffer> | undefined;
    const fetcher = createFixieFetch(
      "http://proxy-user:proxy-pass@proxy.example.usefixie.com",
      async (config) => {
        captured = config;
        return axiosResponse(new ArrayBuffer(0), 204, {});
      },
    );

    const response = await fetcher("https://moogold.example/health");
    expect(captured?.adapter).toBe("http");
    expect(captured?.proxy).toMatchObject({
      protocol: "http",
      host: "proxy.example.usefixie.com",
      port: 80,
    });
    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
  });

  test("bridges an aborted Worker request through Axios CancelToken", async () => {
    const controller = new AbortController();
    let cancellationObserved = false;
    const fetcher = createFixieFetch(
      "https://proxy-user:proxy-pass@proxy.example.usefixie.com:443",
      async (config) => {
        const token = config.cancelToken;
        if (!token) throw new Error("cancel_token_missing");
        await new Promise<never>((_resolve, reject) => {
          token.promise.then((cancel) => {
            cancellationObserved = true;
            reject(cancel);
          });
        });
        throw new Error("unreachable");
      },
    );

    const pending = fetcher("https://moogold.example/health", { signal: controller.signal });
    controller.abort(new DOMException("test timeout", "TimeoutError"));

    await expect(pending).rejects.toMatchObject({ name: "TimeoutError" });
    expect(cancellationObserved).toBe(true);
  });

  test("rejects an HTTPS proxy configured with an IP instead of its TLS hostname", () => {
    expect(() => createFixieFetch("https://proxy-user:proxy-pass@203.0.113.10:443"))
      .toThrow("fixie_https_proxy_requires_hostname");
    expect(() => createFixieFetch("https://proxy-user:proxy-pass@[2001:db8::10]:443"))
      .toThrow("fixie_https_proxy_requires_hostname");
  });

  test("rejects malformed or credential-free proxy URLs before sending a request", () => {
    expect(() => createFixieFetch("not-a-url")).toThrow("fixie_proxy_url_invalid");
    expect(() => createFixieFetch("https://proxy.example.usefixie.com:443")).toThrow("fixie_proxy_url_invalid");
  });

  test("fails closed when the proxy request fails; it never falls back to direct fetch", async () => {
    let attempts = 0;
    const fetcher = createFixieFetch(
      "https://proxy-user:proxy-pass@proxy.example.usefixie.com:443",
      async () => {
        attempts += 1;
        throw Object.assign(new Error("private proxy details"), { code: "ECONNREFUSED" });
      },
    );

    await expect(fetcher("https://moogold.example/")).rejects.toThrow("fixie_proxy_request_failed:ECONNREFUSED");
    expect(attempts).toBe(1);
  });
});
