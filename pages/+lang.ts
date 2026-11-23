import type { PageContext } from "vike/types";

export default (pageContext: PageContext) => {
  const ctx = pageContext as { htmlLang?: string; urlLocale?: string | null };
  return ctx.htmlLang || (ctx.urlLocale === "en" ? "en" : "zh-Hans");
};
