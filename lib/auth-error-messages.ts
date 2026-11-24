export interface ClassifiedAuthError {
  code: string;
  message: string;
}

export function classifyAuthError(error: unknown): ClassifiedAuthError {
  if (!error) {
    return {
      code: "UNKNOWN_ERROR",
      message: "登录或验证失败，请稍后重试。",
    };
  }

  const rawMessage =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : typeof (error as { message?: unknown })?.message === "string"
          ? String((error as { message: unknown }).message)
          : typeof (error as { error?: { message?: unknown } })?.error?.message === "string"
            ? String((error as { error: { message: unknown } }).error.message)
            : "";

  const normalized = rawMessage.toLowerCase();

  if (
    normalized.includes("invalid email or password") ||
    normalized.includes("invalid credentials") ||
    normalized.includes("wrong password")
  ) {
    return {
      code: "INVALID_CREDENTIALS",
      message: "邮箱或密码错误，请检查后重试。",
    };
  }

  if (
    normalized.includes("email not verified") ||
    normalized.includes("verification") ||
    normalized.includes("verify")
  ) {
    return {
      code: "EMAIL_NOT_VERIFIED",
      message: "邮箱尚未验证，请先前往邮箱完成验证。",
    };
  }

  if (
    normalized.includes("user already exists") ||
    normalized.includes("already registered") ||
    normalized.includes("duplicate")
  ) {
    return {
      code: "USER_EXISTS",
      message: "该邮箱已被注册，请直接登录或使用其他邮箱。",
    };
  }

  if (
    normalized.includes("too many requests") ||
    normalized.includes("rate limit")
  ) {
    return {
      code: "RATE_LIMITED",
      message: "操作过于频繁，请稍后再试。",
    };
  }

  if (
    normalized.includes("turnstile") ||
    normalized.includes("captcha") ||
    normalized.includes("challenge")
  ) {
    return {
      code: "CAPTCHA_FAILED",
      message: "人机验证未通过，请重新完成验证。",
    };
  }

  if (
    normalized.includes("oauth") ||
    normalized.includes("state") ||
    normalized.includes("provider") ||
    normalized.includes("popup") ||
    normalized.includes("cancelled") ||
    normalized.includes("canceled")
  ) {
    return {
      code: "OAUTH_ERROR",
      message: "第三方登录未完成或已取消，请重试。",
    };
  }

  if (
    normalized.includes("network") ||
    normalized.includes("fetch") ||
    normalized.includes("timeout")
  ) {
    return {
      code: "NETWORK_ERROR",
      message: "网络连接异常，请检查网络后重试。",
    };
  }

  return {
    code: "AUTH_ERROR",
    message: rawMessage.trim() || "认证请求失败，请稍后重试。",
  };
}
