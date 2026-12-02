// Bun does not provide Cloudflare's virtual Workers module.
// Stub only the binding object for unit tests; production still uses the Worker runtime.
// @ts-expect-error Bun globals are intentionally omitted from project types.
import { mock } from "bun:test";

mock.module("cloudflare:workers", () => ({ env: {} }));
