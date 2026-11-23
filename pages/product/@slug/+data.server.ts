import { render } from "vike/abort";
import { env } from "cloudflare:workers";
import { getPublicProductDetail } from "@/server/catalog/public";
import { getEnabledPaymentProviders } from "@/server/payment/config";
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
  routeParams: { slug: string };
  headers?: Record<string, string | undefined>;
}) {
  return withServerDataErrorHandling("page data: product", pageContext, async () => {
    const preferred = preferredCurrencyFromHeaders(pageContext.headers);
    const product = await getPublicProductDetail(
      env.DB,
      pageContext.routeParams.slug,
      preferred,
    );
    if (!product) throw render(404);
    const paymentProviders = await getEnabledPaymentProviders(env.DB);
    return { ...product, paymentProviders };
  });
}
