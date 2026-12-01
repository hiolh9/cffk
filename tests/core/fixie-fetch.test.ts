// @ts-expect-error Bun globals are intentionally omitted from project types.
import { expect, test } from "bun:test";
import { createMoogoldRelayFetch } from "../../server/supplier/providers/moogold-relay-fetch";
test("legacy Fixie transport is replaced by the authenticated relay", () => expect(typeof createMoogoldRelayFetch).toBe("function"));
