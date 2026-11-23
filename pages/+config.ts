import type { Config } from "vike/types";
import vikeVue from "vike-vue/config";

const config: Config = {
  title: "Sparkpay",
  description: "",
  passToClient: ["user", "site", "rootInitialized", "registrationEnabled", "urlLocale", "htmlLang"],
  headers: ["cookie", "cf-ipcountry", "x-storefront-locale"],
  // 按页面语言输出 <html lang="...">
  lang: (pageContext) =>
    (pageContext as { htmlLang?: string }).htmlLang
    || ((pageContext as { urlLocale?: string | null }).urlLocale === "en" ? "en" : "zh-Hans"),
  extends: [vikeVue],
};

export default config;
