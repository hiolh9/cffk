import type { SupplierPurchaseResult } from "../schema";
import type { BuyerFormField } from "@/lib/buyer-form";

export type SupplierBalance = {
	amountMinor: string;
	currency: string;
};

export type SupplierPurchaseContext = {
	/** ACG product code; distinct from the selected SKU id. */
	code?: string;
	race?: string;
	sku?: Record<string, string>;
	cardId?: number;
	widget?: Record<string, string>;
	deliveryWay?: number;
};

export type SupplierSku = {
	id: string;
	name: string;
	costMinor: string;
	/** Upstream public/retail price, for catalog display only. */
	retailPriceMinor?: string;
	/** Price exposed to the current supplier API identity, for display only. */
	memberPriceMinor?: string;
	/** Live price returned by the supplier valuation endpoint. */
	livePurchasePriceMinor?: string;
	stockQuantity: number;
	active: boolean;
	/** Buyer account fields detected from this upstream variation/SKU. */
	buyerFields?: BuyerFormField[];
	purchaseContext?: SupplierPurchaseContext;
};

export type SupplierProductDirectoryItem = {
	id: string;
	name: string;
	categoryId: number;
};

export type SupplierProduct = {
	id: string;
	name: string;
	description: string;
	imageUrls: string[];
	categoryNames: string[];
	active: boolean;
	updatedAt?: string | null;
	/** Why the supplier detail endpoint could not return this product's SKUs. */
	/** Buyer account fields detected from provider metadata, when available. */
	buyerFields?: BuyerFormField[];
	detailError?: string;
	skus: SupplierSku[];
};

export interface SupplierAdapter {
	testConnection(): Promise<{ siteName: string; balance: SupplierBalance }>;
	listProductCategories?(): { id: number; name: string }[];
	listProductDirectory?(input: {
		categoryId: number;
		forceRefresh?: boolean;
	}): Promise<{ products: SupplierProductDirectoryItem[]; total: number }>;
	listProducts(input: {
		page: number;
		pageSize: number;
		updatedAfter?: string;
		includeInactive?: boolean;
		/** Bypass any provider catalog snapshot and fetch the latest upstream directory. */
		forceRefresh?: boolean;
	}): Promise<{ products: SupplierProduct[]; total: number; warnings?: string[] }>;
	/** Fetch one upstream product without reloading its surrounding catalog page. */
	getProduct?(
    productId: string,
    categoryIdHint?: number,
    options?: { forceRefresh?: boolean },
  ): Promise<SupplierProduct>;
	getSku(productId: string, skuId: string): Promise<SupplierSku>;
	quote?(input: {
		skuId: string;
		quantity: number;
		purchaseContext?: SupplierPurchaseContext;
	}): Promise<{ totalCostMinor: string; unitCostMinor: string }>;
	submitOrder(input: {
		skuId: string;
		quantity: number;
		requestNo: string;
		callbackUrl: string;
		traceId: string;
		purchaseContext?: SupplierPurchaseContext;
		/** Buyer-provided account fields, already mapped to provider parameter names. */
		fields?: Record<string, string>;
	}): Promise<SupplierPurchaseResult>;
	reconcileOrder(input: {
		upstreamOrderId: string | null;
		skuId: string;
		quantity: number;
		requestNo: string;
		callbackUrl: string;
		traceId: string;
		purchaseContext?: SupplierPurchaseContext;
	}): Promise<SupplierPurchaseResult>;
}
