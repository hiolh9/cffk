const SCALE = 10n ** 18n;

export type GasReservePlanInput = {
  enabled: boolean;
  minimumReserveQuantity: string;
  targetReserveQuantity: string;
  onChainBalance: string;
  ledgerBalance: string;
  nativeAssetMyrPrice: number;
  maxTopupMyr: number;
  dailyRemainingMyr: number;
  cooldownActive: boolean;
  hasActiveTopup: boolean;
};

export type GasReservePlan =
  | { eligible: false; reason: string; spendableQuantity: string }
  | { eligible: true; reason: "RESERVE_BELOW_MINIMUM"; spendableQuantity: string; topupQuantity: string; estimatedTopupMyr: number };

function units(value: string): bigint | null {
  const text = String(value ?? "").trim();
  const match = /^(?:0|[1-9]\d*)(?:\.(\d{1,18}))?$/.exec(text);
  if (!match) return null;
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole!) * SCALE + BigInt(fraction.padEnd(18, "0") || "0");
}

function format(value: bigint) {
  const whole = value / SCALE;
  const fraction = (value % SCALE).toString().padStart(18, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

/**
 * Calculates a bounded native-gas refill from the lesser of on-chain and
 * ledger balances. It never authorizes spending the reserve itself.
 * Execution, SideShift quote validation and transaction reconciliation remain
 * separate steps and must fail closed.
 */
export function planGasReserveTopup(input: GasReservePlanInput): GasReservePlan {
  const chain = units(input.onChainBalance);
  const ledger = units(input.ledgerBalance);
  const minimum = units(input.minimumReserveQuantity);
  const target = units(input.targetReserveQuantity);
  if (chain === null || ledger === null || minimum === null || target === null
    || minimum <= 0n || target < minimum) {
    return { eligible: false, reason: "GAS_RESERVE_POLICY_INVALID", spendableQuantity: "0" };
  }
  const available = chain < ledger ? chain : ledger;
  const spendable = available > minimum ? available - minimum : 0n;
  const spendableQuantity = format(spendable);
  if (!input.enabled) return { eligible: false, reason: "GAS_RESERVE_POLICY_DISABLED", spendableQuantity };
  if (input.hasActiveTopup) return { eligible: false, reason: "GAS_TOPUP_ALREADY_ACTIVE", spendableQuantity };
  if (input.cooldownActive) return { eligible: false, reason: "GAS_TOPUP_COOLDOWN_ACTIVE", spendableQuantity };
  if (available >= minimum) return { eligible: false, reason: "GAS_RESERVE_ABOVE_MINIMUM", spendableQuantity };
  if (!Number.isFinite(input.nativeAssetMyrPrice) || input.nativeAssetMyrPrice <= 0
    || !Number.isFinite(input.maxTopupMyr) || input.maxTopupMyr <= 0
    || !Number.isFinite(input.dailyRemainingMyr) || input.dailyRemainingMyr <= 0) {
    return { eligible: false, reason: "GAS_TOPUP_BUDGET_OR_PRICE_UNAVAILABLE", spendableQuantity };
  }
  const gap = target - available;
  const budgetMyr = Math.min(input.maxTopupMyr, input.dailyRemainingMyr);
  const budgetUnits = BigInt(Math.floor((budgetMyr / input.nativeAssetMyrPrice) * 1e8)) * (SCALE / 100_000_000n);
  const topup = gap < budgetUnits ? gap : budgetUnits;
  if (topup <= 0n) return { eligible: false, reason: "GAS_TOPUP_BELOW_MINIMUM", spendableQuantity };
  const topupQuantity = format(topup);
  const estimatedTopupMyr = Number(topup) / 1e18 * input.nativeAssetMyrPrice;
  return {
    eligible: true,
    reason: "RESERVE_BELOW_MINIMUM",
    spendableQuantity,
    topupQuantity,
    estimatedTopupMyr: Math.round(estimatedTopupMyr * 100) / 100,
  };
}
