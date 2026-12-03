import { render } from "vike/abort";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { siteSetting } from "@/database/drizzle/schema";
import { getPublicProductDetail } from "@/server/catalog/public";
import { getEnabledPaymentProvider, getEnabledPaymentProviders } from "@/server/payment/config";
import { resolveCheckoutContext } from "@/server/currency/resolve";
import type { StoreCurrency } from "@/lib/currency";
import { HITPAY_REGION_PAYMENT_METHODS } from "@/lib/region/hitpay";
import { withServerDataErrorHandling } from "@/server/error-handling";

export type Data = Awaited<ReturnType<typeof data>>;

type HeaderBag = Record<string, string | undefined>;

function countryFromHeaders(headers: HeaderBag | undefined) {
  return headers?.["cf-ipcountry"] ?? headers?.["CF-IPCountry"] ?? headers?.["x-vercel-ip-country"] ?? null;
}

function hitpayMethodsFor(input: {
  region: ReturnType<typeof resolveCheckoutContext>["region"];
  config: ReturnType<typeof resolveCheckoutContext>["config"];
  provider: Awaited<ReturnType<typeof getEnabledPaymentProviders>>[number] | undefined;
  currency: string;
}) {
  if (!input.provider || input.provider.provider !== "HITPAY" || input.provider.configStatus !== "valid") return [];
  return HITPAY_REGION_PAYMENT_METHODS.flatMap((method) => {
    if (!input.region.paymentMethodKeys.includes(method.key) || method.currency !== input.currency) return [];
    if (!input.provider!.channels.includes(method.channel as never)) return [];
    const fee = input.config.paymentMethods.find((candidate) =>
      candidate.key === method.key
      && candidate.enabled
      && candidate.chargeCurrency === input.currency
      && (!candidate.regionCodes?.length || candidate.regionCodes.includes(input.region.code)),
    );
    if (!fee) return [];
    return [{
      key: method.key,
      name: fee.label || method.label,
      provider: "HITPAY" as const,
      channel: method.channel,
      currency: fee.chargeCurrency,
      pricingMode: fee.pricingMode,
      percentBps: fee.percentBps ?? 0,
      fixedMinor: fee.fixedMinor ?? 0,
      feeBearer: fee.feeBearer,
    }];
  });
}

function paymegateMethodsFor(input: {
  region: ReturnType<typeof resolveCheckoutContext>["region"];
  config: ReturnType<typeof resolveCheckoutContext>["config"];
  provider: Awaited<ReturnType<typeof getEnabledPaymentProvider>> | null;
  currency: string;
}) {
  if (!input.provider || input.provider.provider !== "PAYMEGATE" || input.provider.configStatus !== "valid") return [];
  let currencies: string[] = [];
  try {
    const parsed = JSON.parse(input.provider.configJson) as { currencies?: unknown };
    if (Array.isArray(parsed.currencies)) currencies = parsed.currencies.filter((value): value is string => typeof value === "string");
  } catch { return []; }

  const methods = [
    { key: "paymegate_aud", currency: "AUD", label: "Visa / Mastercard / Google Pay (AUD)" },
    { key: "paymegate_usd", currency: "USD", label: "Visa / Mastercard / Google Pay (USD)" },
  ] as const;
  return methods.flatMap((method) => {
    if (method.currency !== input.currency || !currencies.includes(method.currency)) return [];
    if (!input.region.paymentMethodKeys.includes(method.key)) return [];
    const fee = input.config.paymentMethods.find((candidate) =>
      candidate.key === method.key
      && candidate.enabled
      && candidate.chargeCurrency === input.currency
      && (!candidate.regionCodes?.length || candidate.regionCodes.includes(input.region.code)),
    );
    if (!fee) return [];
    return [{
      key: method.key,
      name: fee.label || method.label,
      provider: "PAYMEGATE" as const,
      currency: fee.chargeCurrency,
      pricingMode: fee.pricingMode,
      percentBps: fee.percentBps ?? 0,
      fixedMinor: fee.fixedMinor ?? 0,
      feeBearer: fee.feeBearer,
    }];
  });
}

export async function data(pageContext: {
  routeParams: { slug: string };
  headers?: HeaderBag;
}) {
  return withServerDataErrorHandling("page data: product", pageContext, async () => {
    const db = createDrizzleDb(env.DB);
    const [site] = await db
      .select({ regionsConfigJson: siteSetting.regionsConfigJson })
      .from(siteSetting)
      .where(eq(siteSetting.id, 1))
      .limit(1);
    const checkout = resolveCheckoutContext({
      cookieHeader: pageContext.headers?.cookie ?? null,
      cfCountry: countryFromHeaders(pageContext.headers),
      regionsConfigJson: site?.regionsConfigJson ?? null,
    });

    const paymentProviders = await getEnabledPaymentProviders(env.DB);
    const hitpayProvider = paymentProviders.find((provider) => provider.provider === "HITPAY");
    const paymegateProvider = await getEnabledPaymentProvider(env.DB, "PAYMEGATE");
    let product = await getPublicProductDetail(env.DB, pageContext.routeParams.slug, checkout.currency);
    if (!product) throw render(404);

    const methodsForCurrency = (currency: StoreCurrency) => [
      ...hitpayMethodsFor({
        region: checkout.region,
        config: checkout.config,
        provider: hitpayProvider,
        currency,
      }),
      ...paymegateMethodsFor({
        region: checkout.region,
        config: checkout.config,
        provider: paymegateProvider,
        currency,
      }),
    ];
    let paymentMethods = methodsForCurrency(product.currency);

    // If a region's selected price currency has no configured HitPay method,
    // honour the administrator's region price fallback rather than showing a
    // checkout that cannot be paid. HIDE intentionally keeps methods hidden.
    if (!paymentMethods.length && (hitpayProvider || paymegateProvider) && checkout.region.priceFallback !== "HIDE"
      && checkout.region.priceFallback !== product.currency) {
      const fallbackProduct = await getPublicProductDetail(
        env.DB,
        pageContext.routeParams.slug,
        checkout.region.priceFallback,
      );
      if (fallbackProduct) {
        const fallbackMethods = methodsForCurrency(fallbackProduct.currency);
        if (fallbackMethods.length) {
          product = fallbackProduct;
          paymentMethods = fallbackMethods;
        }
      }
    }

    const paymentMethodsByCurrency: Partial<Record<StoreCurrency, typeof paymentMethods>> = {};
    for (const currency of new Set(product.skus.map((sku) => sku.currency))) {
      paymentMethodsByCurrency[currency] = methodsForCurrency(currency);
    }
    paymentMethods = paymentMethodsByCurrency[product.currency] ?? methodsForCurrency(product.currency);

    return {
      ...product,
      paymentProviders,
      paymentMethods,
      paymentMethodsByCurrency,
      regionCode: checkout.region.code,
      preferredCurrency: checkout.currency,
      priceFallback: checkout.region.priceFallback,
    };
  });
}
