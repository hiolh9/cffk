// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import type { AwsClient } from "aws4fetch";
import { readMediaCache, storageFetchWithRetry } from "../../server/media/storage-client";

describe("media storage proxy resilience", () => {
  test("retries a transient 404 for GET requests before returning the media object", async () => {
    let attempts = 0;
    const client = {
      fetch: async () => {
        attempts += 1;
        return attempts === 1
          ? new Response("not ready", { status: 404 })
          : new Response("image-bytes", { status: 200 });
      },
    } as unknown as AwsClient;

    const response = await storageFetchWithRetry(
      client,
      "https://storage.example.test/media/image.webp",
      { method: "GET" },
      { initialDelayMs: 0 },
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("image-bytes");
    expect(attempts).toBe(2);
  });

  test("does not retry a 404 for DELETE requests", async () => {
    let attempts = 0;
    const client = {
      fetch: async () => {
        attempts += 1;
        return new Response(null, { status: 404 });
      },
    } as unknown as AwsClient;

    const response = await storageFetchWithRetry(
      client,
      "https://storage.example.test/media/image.webp",
      { method: "DELETE" },
      { initialDelayMs: 0 },
    );

    expect(response.status).toBe(404);
    expect(attempts).toBe(1);
  });

  test("retries temporary network errors with a fresh request", async () => {
    let attempts = 0;
    const client = {
      fetch: async () => {
        attempts += 1;
        if (attempts === 1) throw new TypeError("temporary network failure");
        return new Response("image-bytes", { status: 200 });
      },
    } as unknown as AwsClient;

    const response = await storageFetchWithRetry(
      client,
      "https://storage.example.test/media/image.webp",
      { method: "GET" },
      { initialDelayMs: 0 },
    );

    expect(response.status).toBe(200);
    expect(attempts).toBe(2);
  });

  test("falls back to the origin when Cache API lookup fails", async () => {
    const cache = {
      match: async () => {
        throw new Error("cache unavailable");
      },
    } as unknown as Cache;

    await expect(
      readMediaCache(cache, new Request("https://store.example.test/media/proxy/media/image.webp")),
    ).resolves.toBeUndefined();
  });
});
