export class AppError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "AppError";
    this.code = code;
  }
}

type TelefuncAbort = { abortValue?: unknown };

export function appError(code: string): never {
  throw new AppError(code);
}

export function errorCode(cause: unknown) {
  if (cause instanceof AppError) return cause.code;
  if (typeof cause === "object" && cause !== null && "code" in cause && typeof (cause as { code?: unknown }).code === "string") return (cause as { code: string }).code;
  if (typeof cause === "object" && cause !== null && "abortValue" in cause) {
    const abortValue = (cause as TelefuncAbort).abortValue;
    if (typeof abortValue === "object" && abortValue !== null && "code" in abortValue && typeof abortValue.code === "string") return abortValue.code;
  }
  if (cause instanceof Error) {
    if (/^[A-Z][A-Z0-9_:-]+$/.test(cause.message)) return cause.message;
    // Provider errors may append a human-readable (mixed-case) explanation to
    // a stable machine code, e.g. TURNKEY_EVM_API_403_7_You dont have...
    // Preserve only known integration prefixes and strip unsafe characters.
    const providerError = cause.message.match(/^(TURNKEY_EVM_API_\\d{3}|SIDESHIFT_EVM_RPC_[A-Z0-9_:-]+|TURNKEY_PREFLIGHT_[A-Z0-9_:-]+|TURNKEY_EVM_[A-Z0-9_:-]+|PAYMEGATE_EVM_[A-Z0-9_:-]+)/);
    if (providerError) {
      return cause.message
        .replace(/https?:\\/\\/[^\\s"'<>]+/gi, "[url]")
        .replace(/0x[0-9a-f]{40,}/gi, "[hex]")
        .replace(/[\\r\\n\\t]+/g, " ")
        .replace(/[^a-zA-Z0-9 _.:/()\\-]/g, "")
        .slice(0, 180);
    }
  }
  return "REQUEST_FAILED";
}
