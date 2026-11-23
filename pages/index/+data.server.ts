import { env } from "cloudflare:workers";
import { getPublicCatalog } from "@/server/catalog/public";
import { withServerDataErrorHandling } from "@/server/error-handling";
import {
  CURRENCY_COOKIE,
  DEFAULT_STORE_CURRENCY,
  isStoreCurrency,
  type StoreCurrency,
} from "@/lib/currency";

export type Data = Awaited<ReturnType<typeof data>>;

function readCookie(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    if (part.slice(0, i).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      return part.slice(i + 1).trim();
    }
  }
  return null;
}

function preferredCurrencyFromHeaders(
  headers: Record<string, string | undefined> | undefined,
): StoreCurrency {
  const raw =
    readCookie(headers?.cookie, CURRENCY_COOKIE) ||
    readCookie(headers?.cookie, "storefront-currency");
  if (raw && isStoreCurrency(raw)) return raw;
  return DEFAULT_STORE_CURRENCY;
}

export async function data(pageContext: {
  headers?: Record<string, string | undefined>;
}) {
  const preferred = preferredCurrencyFromHeaders(pageContext.headers);
  return withServerDataErrorHandling("page data: index", pageContext, () =>
    getPublicCatalog(env.DB, preferred),
  );
}
