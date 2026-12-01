import { render } from "vike/abort";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { siteSetting } from "@/database/drizzle/schema";
import { getPublicProductDetail } from "@/server/catalog/public";
import { getEnabledPaymentProviders } from "@/server/payment/config";
import { resolveCheckoutContext } from "@/server/currency/resolve";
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
    let product = await getPublicProductDetail(env.DB, pageContext.routeParams.slug, checkout.currency);
    if (!product) throw render(404);

    let paymentMethods = hitpayMethodsFor({
      region: checkout.region,
      config: checkout.config,
      provider: hitpayProvider,
      currency: product.currency,
    });

    // If a region's selected price currency has no configured HitPay method,
    // honour the administrator's region price fallback rather than showing a
    // checkout that cannot be paid. HIDE intentionally keeps methods hidden.
    if (!paymentMethods.length && hitpayProvider && checkout.region.priceFallback !== "HIDE"
      && checkout.region.priceFallback !== product.currency) {
      const fallbackProduct = await getPublicProductDetail(
        env.DB,
        pageContext.routeParams.slug,
        checkout.region.priceFallback,
      );
      if (fallbackProduct) {
        const fallbackMethods = hitpayMethodsFor({
          region: checkout.region,
          config: checkout.config,
          provider: hitpayProvider,
          currency: fallbackProduct.currency,
        });
        if (fallbackMethods.length) {
          product = fallbackProduct;
          paymentMethods = fallbackMethods;
        }
      }
    }

    return {
      ...product,
      paymentProviders,
      paymentMethods,
      regionCode: checkout.region.code,
      preferredCurrency: checkout.currency,
      priceFallback: checkout.region.priceFallback,
    };
  });
}
