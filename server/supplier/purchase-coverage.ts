export type SupplierPurchaseQuote = {
  unitCostMinor: string;
  totalCostMinor: string;
};

/**
 * Return a checked supplier purchase cost in the supplier account's currency.
 * When a provider does not expose a live valuation endpoint (MooGold), use its
 * freshly queried SKU cost multiplied by the requested quantity.
 */
export function resolveSupplierPurchaseCost(input: {
  quote?: SupplierPurchaseQuote | null;
  fallbackUnitCostMinor: string;
  quantity: number;
}): SupplierPurchaseQuote | null {
  if (!Number.isSafeInteger(input.quantity) || input.quantity < 1) return null;
  const unitCostMinor = input.quote?.unitCostMinor ?? input.fallbackUnitCostMinor;
  if (!/^(0|[1-9]\d*)$/.test(unitCostMinor)) return null;

  const totalCostMinor = input.quote?.totalCostMinor
    ?? (BigInt(unitCostMinor) * BigInt(input.quantity)).toString();
  if (!/^(0|[1-9]\d*)$/.test(totalCostMinor)) return null;

  return { unitCostMinor, totalCostMinor };
}

export type SupplierPurchaseCoverageFailure =
  | "SUPPLIER_LIVE_QUOTE_INVALID"
  | "SUPPLIER_BALANCE_INVALID"
  | "SUPPLIER_BALANCE_CURRENCY_MISMATCH"
  | "SUPPLIER_COST_LIMIT_EXCEEDED"
  | "SUPPLIER_ACCOUNT_COST_LIMIT"
  | "SUPPLIER_BALANCE_INSUFFICIENT";

/**
 * Checks that the current upstream wallet can cover this purchase after the
 * configured reserve. Supplier costs, wallet balances and reserve values are
 * all minor units in the supplier account currency (not the buyer's currency).
 */
export function getSupplierPurchaseCoverageFailure(input: {
  accountCurrency: string;
  balanceCurrency: string;
  balanceMinor: string;
  reserveBalanceMinor: string;
  unitCostMinor: string;
  totalCostMinor: string;
  bindingMaxCostMinor: string;
  accountMaxOrderCostMinor: string | null;
}): SupplierPurchaseCoverageFailure | null {
  const balanceValues = [input.balanceMinor, input.reserveBalanceMinor];
  if (balanceValues.some((value) => !/^(0|[1-9]\d*)$/.test(value))) {
    return "SUPPLIER_BALANCE_INVALID";
  }
  const costValues = [
    input.unitCostMinor,
    input.totalCostMinor,
    input.bindingMaxCostMinor,
    ...(input.accountMaxOrderCostMinor === null ? [] : [input.accountMaxOrderCostMinor]),
  ];
  if (costValues.some((value) => !/^(0|[1-9]\d*)$/.test(value))) {
    return "SUPPLIER_LIVE_QUOTE_INVALID";
  }
  if (input.accountCurrency.trim().toUpperCase() !== input.balanceCurrency.trim().toUpperCase()) {
    return "SUPPLIER_BALANCE_CURRENCY_MISMATCH";
  }

  const unitCost = BigInt(input.unitCostMinor);
  const totalCost = BigInt(input.totalCostMinor);
  if (unitCost > BigInt(input.bindingMaxCostMinor)) return "SUPPLIER_COST_LIMIT_EXCEEDED";
  if (input.accountMaxOrderCostMinor !== null && totalCost > BigInt(input.accountMaxOrderCostMinor)) {
    return "SUPPLIER_ACCOUNT_COST_LIMIT";
  }
  if (BigInt(input.balanceMinor) - BigInt(input.reserveBalanceMinor) < totalCost) {
    return "SUPPLIER_BALANCE_INSUFFICIENT";
  }
  return null;
}


/**
 * Returns the exact MYR minor-unit shortfall only for a Paymegate-funded order
 * when a verified, configured MooGold auto-reload policy can cover it in one bounded reload. This does not
 * waive stock, quote, currency, per-SKU or per-account cost checks.
 */
export function getMooGoldAutoFundingShortfall(input: {
  provider: string;
  paymentProvider: string;
  coverageFailure: SupplierPurchaseCoverageFailure | null;
  balanceMinor: string;
  reserveBalanceMinor: string;
  totalCostMinor: string;
  accountCurrency: string;
  balanceCurrency: string;
  policy: {
    enabled: boolean;
    updatedBy: string | null;
    minimumBalanceMinor: number;
    targetBalanceMinor: number;
    maxReloadMinor: number;
    maxDailyReloadMinor: number;
    maximumUsdtMyrRate: number | null;
  } | null;
}): string | null {
  if (input.provider.trim().toLowerCase() !== "moogold"
    || input.paymentProvider.trim().toUpperCase() !== "PAYMEGATE"
    || input.coverageFailure !== "SUPPLIER_BALANCE_INSUFFICIENT"
    || input.accountCurrency.trim().toUpperCase() !== "MYR"
    || input.balanceCurrency.trim().toUpperCase() !== "MYR"
    || !input.policy?.enabled
    || !input.policy.updatedBy?.trim()) return null;

  const balanceValues = [input.balanceMinor, input.reserveBalanceMinor, input.totalCostMinor];
  if (balanceValues.some((value) => !/^(0|[1-9]\d*)$/.test(value))) return null;
  const policyValues = [
    input.policy.minimumBalanceMinor,
    input.policy.targetBalanceMinor,
    input.policy.maxReloadMinor,
    input.policy.maxDailyReloadMinor,
  ];
  if (policyValues.some((value) => !Number.isSafeInteger(value) || value < 0)
    || input.policy.minimumBalanceMinor <= 0
    || input.policy.targetBalanceMinor <= input.policy.minimumBalanceMinor
    || input.policy.maxReloadMinor <= 0
    || input.policy.maxDailyReloadMinor < input.policy.maxReloadMinor
    || input.policy.maximumUsdtMyrRate === null
    || !Number.isFinite(input.policy.maximumUsdtMyrRate)
    || input.policy.maximumUsdtMyrRate <= 0) return null;

  const balance = BigInt(input.balanceMinor);
  const required = BigInt(input.totalCostMinor) + BigInt(input.reserveBalanceMinor);
  const shortfall = required - balance;
  if (shortfall <= 0n || shortfall > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  // SideShift's automatic fixed-quote flow does not accept a settlement below
  // 1 USDT. Reserve enough MYR capacity for that floor when the order gap is tiny.
  const minimumTransferMyrMinor = Math.ceil(input.policy.maximumUsdtMyrRate * 100);
  if (!Number.isSafeInteger(minimumTransferMyrMinor) || minimumTransferMyrMinor <= 0) return null;
  const requiredReload = shortfall > BigInt(minimumTransferMyrMinor)
    ? shortfall
    : BigInt(minimumTransferMyrMinor);
  if (BigInt(input.policy.targetBalanceMinor) < required
    || BigInt(input.policy.maxReloadMinor) < requiredReload
    || BigInt(input.policy.maxDailyReloadMinor) < requiredReload) return null;
  return shortfall.toString();
}
