import { describe, expect, test } from "bun:test";
import { MoogoldAdapter } from "../../server/supplier/providers/moogold";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function createAdapter(
  responseBody: unknown,
  status = 200,
  captureRequest?: (path: string, payload: Record<string, unknown>) => void,
) {
  return new MoogoldAdapter({
    baseUrl: "https://moogold-validation.example",
    partnerId: "partner-validation",
    secretKey: "secret-key",
    categoryIds: [50],
    currency: "USD",
    currencyDecimals: 2,
    fetcher: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (!path.endsWith("/product/validate")) {
        throw new Error("Unexpected MooGold endpoint: " + path);
      }
      const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      captureRequest?.(path, payload);
      return jsonResponse(responseBody, status);
    },
  });
}

describe("MooGold product validation classification", () => {
  test("recognizes the documented successful validation response", async () => {
    const adapter = createAdapter({
      status: "true",
      message: "Account has been validated.",
      username: "MooGold",
    });

    await expect(adapter.validateAccount({
      productId: "215570",
      fields: { "User ID": "12314123", Server: "3402" },
    })).resolves.toEqual({
      status: "valid",
      username: "MooGold",
      message: "Account has been validated.",
    });
  });

  test("skips validation only when MooGold explicitly says it is unsupported", async () => {
    const adapter = createAdapter({
      err_code: 9001,
      err_message: "This product does not support validation.",
    });

    await expect(adapter.validateAccount({
      productId: "215570",
      fields: { "User ID": "12314123" },
    })).resolves.toMatchObject({
      status: "unsupported",
      message: "This product does not support validation.",
      code: "moogold_api_9001",
    });
  });

  test("sends the documented Validate Product payload and keeps product-id as a string", async () => {
    let requestPath = "";
    let requestPayload: Record<string, unknown> = {};
    const adapter = createAdapter(
      { status: "true", message: "Account has been validated." },
      200,
      (path, payload) => {
        requestPath = path;
        requestPayload = payload;
      },
    );

    await expect(adapter.validateAccount({
      productId: "00428075",
      fields: { "User ID": " 123123141 ", Server: " Asia " },
    })).resolves.toMatchObject({ status: "valid" });

    expect(requestPath).toBe("/wp-json/v1/api/product/validate");
    expect(requestPayload).toEqual({
      path: "product/validate",
      data: {
        "product-id": "00428075",
        "User ID": "123123141",
        Server: "Asia",
      },
    });
  });

  test.each([
    "Current SKU does not support validation.",
    "This SKU is not supported for validation.",
    "Validation is not supported for the selected SKU.",
    "The current SKU is not supported.",
  ])("skips validation for SKU-level unsupported response: %s", async (message) => {
    const adapter = createAdapter({ status: "false", message });

    await expect(adapter.validateAccount({
      productId: "215570",
      fields: { "User ID": "12314123" },
    })).resolves.toMatchObject({
      status: "unsupported",
      message,
    });
  });

  test("classifies an explicitly invalid User ID separately", async () => {
    const adapter = createAdapter({
      status: "false",
      message: "Invalid User ID",
    });

    await expect(adapter.validateAccount({
      productId: "215570",
      fields: { "User ID": "bad-id" },
    })).resolves.toMatchObject({
      status: "invalid_account",
      message: "Invalid User ID",
    });
  });

  test("does not treat MooGold product activation error 119 as unsupported validation", async () => {
    const adapter = createAdapter({
      err_code: 119,
      err_message: "Access to this product is not enabled by default. Please contact your account manager to request activation.",
    });

    await expect(adapter.validateAccount({
      productId: "215570",
      fields: { "User ID": "12314123" },
    })).resolves.toMatchObject({
      status: "api_error",
      code: "moogold_api_119",
    });
  });

  test("does not skip validation for an account-level unsupported message", async () => {
    const adapter = createAdapter({
      status: "false",
      message: "Validation is not supported on this API account.",
    });

    await expect(adapter.validateAccount({
      productId: "215570",
      fields: { "User ID": "12314123" },
    })).resolves.toMatchObject({
      status: "api_error",
    });
  });

  test("keeps generic validation rejection fail-closed as an API error", async () => {
    const adapter = createAdapter({
      status: "false",
      message: "Validation failed",
    });

    await expect(adapter.validateAccount({
      productId: "215570",
      fields: { "User ID": "12314123" },
    })).resolves.toMatchObject({
      status: "api_error",
      message: "Validation failed",
    });
  });
});
