import type { PageContextServer } from "vike/types";
import { env } from "@/server/env";
import { DEFAULT_FOOTER_TEXT, DEFAULT_SUPPORT_CONTACT, getSiteSettings, toPublicSiteSettings } from "@/server/site/public-settings";

function headerGet(pageContext: PageContextServer, name: string): string | null {
  const headers = (pageContext as { headers?: Headers | Record<string, string> }).headers;
  if (!headers) return null;
  if (typeof (headers as Headers).get === "function") return (headers as Headers).get(name);
  const key = Object.keys(headers as Record<string, string>).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? (headers as Record<string, string>)[key] ?? null : null;
}

export async function onBeforeRender(pageContext: PageContextServer) {
  const localeHeader = headerGet(pageContext, "x-storefront-locale");
  const urlLocale = localeHeader === "en-US" ? "en" : null;
  const cookie = headerGet(pageContext, "cookie") || "";
  const m = cookie.match(/(?:^|;\s*)storefront-locale=([^;]*)/);
  const cookieLocale = m ? decodeURIComponent(m[1].trim()) : "";

  let htmlLang = "zh-Hans";
  if (localeHeader === "en-US" || cookieLocale === "en-US" || urlLocale === "en") {
    htmlLang = "en";
  } else if (cookieLocale === "zh-TW") {
    htmlLang = "zh-Hant";
  }

  
  try {
    return {
      pageContext: {
        site: toPublicSiteSettings(await getSiteSettings(env.DB)),
        urlLocale,
        htmlLang,
      },
    };
  } catch {
    return {
      pageContext: {
        urlLocale,
        site: {
          name: "Sparkpay",
          subtitle: null,
          siteUrl: null,
          logo: null,
          logoIcon: null,
          notice: null,
          supportContact: DEFAULT_SUPPORT_CONTACT,
          footerText: DEFAULT_FOOTER_TEXT,
          orderNotice: null,
          headCode: null,
          footerCode: null,
        },
        htmlLang,
      },
    };
  }
}
