import { eq } from "drizzle-orm";
import { siteSetting } from "@/database/drizzle/schema";
import type { StoreCurrency } from "@/lib/currency";
import { listPaymentQuotesForRegion, listStorefrontCurrencies, parseRegionsCheckoutConfig } from "@/lib/region/config";
import { countryFromCheckoutRequest, resolveCheckoutContextFromRequest } from "@/server/currency/resolve";
import { telefuncAction } from "@/server/telefunc-action";
import { getContext } from "telefunc";
import { requireDatabase } from "@/server/telefunc-context";

async function loadRegionsJson(db: ReturnType<typeof requireDatabase>["db"]) {
  try {
    const [row] = await db
      .select({ regionsConfigJson: siteSetting.regionsConfigJson })
      .from(siteSetting)
      .where(eq(siteSetting.id, 1))
      .limit(1);
    return row?.regionsConfigJson ?? null;
  } catch {
    return null;
  }
}

async function internalOnGetCheckoutRegionContext(input?: {
  listAmountMinor?: number;
  listCurrency?: string;
  country?: string | null;
}) {
  // Capture Telefunc context before the first await (required by Telefunc 0.2.x).
  const requestContext = getContext() as { request?: Request & { cf?: { country?: string } } };
  const { db } = requireDatabase();
  const regionsConfigJson = await loadRegionsJson(db);
  const checkout = resolveCheckoutContextFromRequest({
    request: requestContext.request,
    country: input?.country,
    regionsConfigJson,
  });
  const { config, region, currency } = checkout;
  const country = countryFromCheckoutRequest(requestContext.request) ?? input?.country ?? null;
  const { enabledCurrencies, allowedInRegion } = listStorefrontCurrencies(config, country);

  const listAmountMinor = Math.max(0, Math.floor(Number(input?.listAmountMinor) || 0));
  const listCurrency = (input?.listCurrency || currency) as StoreCurrency;
  const quotes =
    listAmountMinor > 0
      ? listPaymentQuotesForRegion({
          config,
          region,
          listAmountMinor,
          listCurrency,
        })
      : [];

  return {
    regionCode: region.code,
    regionLabel: region.label,
    currency,
    allowUserCurrencySwitch: region.allowUserCurrencySwitch,
    allowedCurrencies: allowedInRegion,
    enabledCurrencies,
    paymentMethodKeys: region.paymentMethodKeys,
    quotes,
  };
}

async function internalOnGetStorefrontCurrencies(input?: { country?: string | null }) {
  // Capture Telefunc context before the first await (required by Telefunc 0.2.x).
  const requestContext = getContext() as { request?: Request & { cf?: { country?: string } } };
  const { db } = requireDatabase();
  const regionsConfigJson = await loadRegionsJson(db);
  const config = parseRegionsCheckoutConfig(regionsConfigJson);
  const country = countryFromCheckoutRequest(requestContext.request) ?? input?.country ?? null;
  const { enabledCurrencies, region, allowedInRegion } = listStorefrontCurrencies(config, country);
  return {
    enabledCurrencies,
    regionCode: region.code,
    displayCurrency: region.displayCurrency,
    allowUserCurrencySwitch: region.allowUserCurrencySwitch,
    allowedCurrencies: allowedInRegion,
  };
}

export const onGetCheckoutRegionContext = telefuncAction(internalOnGetCheckoutRegionContext);
export const onGetStorefrontCurrencies = telefuncAction(internalOnGetStorefrontCurrencies);
