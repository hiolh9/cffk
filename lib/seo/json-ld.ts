/**
 * Schema.org JSON-LD builders for storefront SEO.
 * Product offers always use the same price + currency as the page (SSR regional price).
 */

export type ProductJsonLdInput = {
  name: string;
  slug: string;
  description?: string | null;
  subtitle?: string | null;
  coverImage?: string | null;
  categoryName?: string | null;
  /** Display / list price string (major units), already resolved for preferred currency */
  price: string;
  lowPrice?: string;
  highPrice?: string;
  availableStock?: number | null;
  ratingValue?: string | number | null;
  reviewCount?: number | null;
  /** ISO 4217, e.g. MYR / USD — must match visible price */
  currency: string;
  siteName: string;
  siteUrl: string;
  productUrl: string;
  /** Optional per-SKU offers for richer markup */
  skus?: Array<{
    name?: string;
    price: string;
    currency?: string;
    availableStock?: number | null;
  }>;
};

export type SiteJsonLdInput = {
  siteName: string;
  siteUrl: string;
  description?: string | null;
  logoUrl?: string | null;
};

function plainText(html: string | null | undefined, max = 5000): string {
  if (!html) return "";
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function absUrl(value: string | null | undefined, base: string): string | undefined {
  if (!value?.trim()) return undefined;
  try {
    return new URL(value, base.endsWith("/") ? base : `${base}/`).toString();
  } catch {
    return undefined;
  }
}

function availability(stock: number | null | undefined): string {
  if (stock === null || stock === undefined) return "https://schema.org/InStock";
  if (stock <= 0) return "https://schema.org/OutOfStock";
  return "https://schema.org/InStock";
}

function normalizePrice(value: string | number | undefined | null): string {
  if (value == null || value === "") return "0";
  const n = typeof value === "number" ? value : Number(String(value).replace(/,/g, ""));
  if (!Number.isFinite(n)) return String(value);
  // Schema.org expects decimal string without currency symbol
  return (Math.round(n * 100) / 100).toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
}

function normalizeCurrency(code: string | undefined | null): string {
  const c = (code || "MYR").toString().trim().toUpperCase();
  return /^[A-Z]{3}$/.test(c) ? c : "MYR";
}

/**
 * Build Product + Offer / AggregateOffer.
 * priceCurrency is always taken from the resolved storefront currency (same as UI).
 */
export function buildProductJsonLd(input: ProductJsonLdInput): Record<string, unknown>[] {
  const currency = normalizeCurrency(input.currency);
  const desc =
    plainText(input.description) ||
    plainText(input.subtitle) ||
    `${input.name} — digital goods at ${input.siteName}`;

  const image = absUrl(input.coverImage, input.siteUrl);

  const skuOffers = (input.skus || [])
    .filter((s) => s.price != null && String(s.price).length > 0)
    .map((s) => ({
      "@type": "Offer",
      name: s.name || undefined,
      url: input.productUrl,
      price: normalizePrice(s.price),
      priceCurrency: normalizeCurrency(s.currency || currency),
      availability: availability(s.availableStock),
      itemCondition: "https://schema.org/NewCondition",
    }));

  let offers: Record<string, unknown>;
  if (skuOffers.length > 1) {
    const prices = skuOffers.map((o) => Number(o.price)).filter((n) => Number.isFinite(n));
    const low = input.lowPrice ?? (prices.length ? String(Math.min(...prices)) : input.price);
    const high = input.highPrice ?? (prices.length ? String(Math.max(...prices)) : input.price);
    offers = {
      "@type": "AggregateOffer",
      url: input.productUrl,
      priceCurrency: currency,
      lowPrice: normalizePrice(low),
      highPrice: normalizePrice(high),
      offerCount: skuOffers.length,
      availability: availability(input.availableStock),
      offers: skuOffers,
    };
  } else if (skuOffers.length === 1) {
    offers = skuOffers[0]!;
  } else {
    offers = {
      "@type": "Offer",
      url: input.productUrl,
      price: normalizePrice(input.price),
      priceCurrency: currency,
      availability: availability(input.availableStock),
      itemCondition: "https://schema.org/NewCondition",
    };
  }

  const product: Record<string, unknown> = {
    "@type": "Product",
    "@id": `${input.productUrl}#product`,
    name: input.name,
    description: desc,
    sku: input.slug,
    url: input.productUrl,
    ...(image ? { image: [image] } : {}),
    ...(input.categoryName
      ? { category: input.categoryName, brand: { "@type": "Brand", name: input.siteName } }
      : { brand: { "@type": "Brand", name: input.siteName } }),
    offers,
  };

  const rating = input.ratingValue != null && String(input.ratingValue).trim() !== ""
    ? Number(input.ratingValue)
    : null;
  const reviews = input.reviewCount != null ? Number(input.reviewCount) : null;
  if (rating != null && Number.isFinite(rating) && reviews != null && reviews > 0) {
    product.aggregateRating = {
      "@type": "AggregateRating",
      ratingValue: String(rating),
      reviewCount: String(Math.trunc(reviews)),
      bestRating: "5",
      worstRating: "1",
    };
  }

  return [
    {
      "@context": "https://schema.org",
      ...product,
    },
  ];
}

export function buildSiteJsonLd(input: SiteJsonLdInput): Record<string, unknown>[] {
  const origin = input.siteUrl.replace(/\/$/, "");
  const logo = absUrl(input.logoUrl, origin);
  return [
    {
      "@context": "https://schema.org",
      "@type": "Organization",
      name: input.siteName,
      url: origin,
      ...(logo ? { logo } : {}),
    },
    {
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: input.siteName,
      url: origin,
      description: plainText(input.description, 300) || undefined,
      potentialAction: {
        "@type": "SearchAction",
        target: `${origin}/?q={search_term_string}`,
        "query-input": "required name=search_term_string",
      },
    },
  ];
}

export function stringifyJsonLd(nodes: unknown): string {
  return JSON.stringify(nodes);
}
