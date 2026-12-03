export type AuthErrorKind =
  | "captcha"
  | "rateLimited"
  | "origin"
  | "emailNotVerified"
  | "accountDisabled"
  | "credentials"
  | "unknown";

type AuthErrorLike = {
  code?: unknown;
  message?: unknown;
  status?: unknown;
  statusCode?: unknown;
  error?: { code?: unknown; message?: unknown } | unknown;
};

function readText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function classifyAuthError(error: unknown): AuthErrorKind {
  if (!error) return "unknown";

  const value = error as AuthErrorLike;
  const nested = value.error && typeof value.error === "object"
    ? value.error as { code?: unknown; message?: unknown }
    : null;
  const code = [
    readText(value.code),
    readText(nested?.code),
  ].join(" ").toLowerCase().replace(/[_-]+/g, " ");
  const message = [
    error instanceof Error ? error.message : "",
    readText(value.message),
    readText(nested?.message),
    typeof value.error === "string" ? value.error : "",
    typeof error === "string" ? error : "",
  ].filter(Boolean).join(" ").toLowerCase();
  const normalized = `${code} ${message}`;

  // Match CAPTCHA errors before generic "verification" text. Better Auth's
  // CAPTCHA_VERIFICATION_FAILED message also contains the word "verification".
  if (
    normalized.includes("captcha")
    || normalized.includes("turnstile")
    || normalized.includes("challenge")
  ) {
    return "captcha";
  }

  if (
    normalized.includes("too many requests")
    || normalized.includes("rate limit")
    || normalized.includes("rate limited")
    || normalized.includes("login locked")
    || Number(value.status ?? value.statusCode) === 429
  ) {
    return "rateLimited";
  }

  if (
    normalized.includes("account disabled")
    || normalized.includes("user disabled")
    || normalized.includes("account is disabled")
  ) {
    return "accountDisabled";
  }

  if (
    normalized.includes("invalid origin")
    || normalized.includes("origin not allowed")
    || normalized.includes("cors rejected")
    || normalized.includes("trusted origin")
  ) {
    return "origin";
  }

  if (
    normalized.includes("email not verified")
    || normalized.includes("email is not verified")
    || normalized.includes("email verification required")
    || normalized.includes("verification email")
  ) {
    return "emailNotVerified";
  }

  if (
    normalized.includes("invalid email or password")
    || normalized.includes("invalid credentials")
    || normalized.includes("wrong password")
  ) {
    return "credentials";
  }

  return "unknown";
}
