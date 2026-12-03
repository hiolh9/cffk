// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { classifyAuthError } from "../../lib/auth-error-messages";

describe("storefront login error classification", () => {
  test("classifies Turnstile verification failures as CAPTCHA errors before generic verification text", () => {
    expect(classifyAuthError({
      code: "CAPTCHA_VERIFICATION_FAILED",
      message: "Captcha verification failed",
    })).toBe("captcha");
    expect(classifyAuthError({ message: "Missing CAPTCHA response" })).toBe("captcha");
  });

  test("classifies an email verification requirement separately", () => {
    expect(classifyAuthError({
      code: "EMAIL_NOT_VERIFIED",
      message: "Email not verified",
    })).toBe("emailNotVerified");
  });

  test("classifies credentials, rate limiting and disabled accounts", () => {
    expect(classifyAuthError({ message: "Invalid email or password" })).toBe("credentials");
    expect(classifyAuthError({ code: "TOO_MANY_REQUESTS", status: 429 })).toBe("rateLimited");
    expect(classifyAuthError({ code: "ACCOUNT_DISABLED", message: "Account is disabled" })).toBe("accountDisabled");
  });

  test("uses a safe fallback for unrecognized errors", () => {
    expect(classifyAuthError(new Error("unexpected failure"))).toBe("unknown");
    expect(classifyAuthError(null)).toBe("unknown");
  });
});
