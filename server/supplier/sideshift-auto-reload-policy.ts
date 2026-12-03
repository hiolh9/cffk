export type SideShiftAutoReloadPolicy = {
  enabled: boolean;
  minimumBalanceMinor: number;
  targetBalanceMinor: number;
  maxReloadMinor: number;
  maxDailyReloadMinor: number;
  cooldownMinutes: number;
  maximumUsdtMyrRate: number | null;
};

export type SideShiftAutoReloadPlanInput = {
  policy: SideShiftAutoReloadPolicy;
  currentBalanceMinor: number;
  dailyCommittedMinor: number;
  lastClaimAt: number | null;
  now: number;
  hasActiveClaim: boolean;
};

export type SideShiftAutoReloadPlan =
  | { eligible: false; reason: string }
  | { eligible: true; requestedMyrMinor: number; requestedUsdt: string };

function validMinor(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function validateSideShiftAutoReloadPolicy(policy: SideShiftAutoReloadPolicy) {
  if (!validMinor(policy.minimumBalanceMinor)
    || !validMinor(policy.targetBalanceMinor)
    || !validMinor(policy.maxReloadMinor)
    || !validMinor(policy.maxDailyReloadMinor)
    || policy.targetBalanceMinor <= policy.minimumBalanceMinor
    || policy.maxReloadMinor <= 0
    || policy.maxDailyReloadMinor < policy.maxReloadMinor
    || !Number.isSafeInteger(policy.cooldownMinutes)
    || policy.cooldownMinutes < 1
    || policy.maximumUsdtMyrRate === null
    || !Number.isFinite(policy.maximumUsdtMyrRate)
    || policy.maximumUsdtMyrRate <= 0) {
    throw new Error("SIDESHIFT_AUTO_RELOAD_POLICY_INVALID");
  }
}

/** Pure planner only: callers must atomically claim the daily budget before creating any supplier order. */
export function planSideShiftAutoReload(input: SideShiftAutoReloadPlanInput): SideShiftAutoReloadPlan {
  const { policy } = input;
  if (!policy.enabled) return { eligible: false, reason: "DISABLED" };
  try { validateSideShiftAutoReloadPolicy(policy); } catch { return { eligible: false, reason: "POLICY_INVALID" }; }
  if (!validMinor(input.currentBalanceMinor) || !validMinor(input.dailyCommittedMinor)
    || !Number.isFinite(input.now) || input.now < 0) return { eligible: false, reason: "BALANCE_OR_USAGE_INVALID" };
  if (input.hasActiveClaim) return { eligible: false, reason: "ACTIVE_CLAIM_EXISTS" };
  if (input.lastClaimAt !== null) {
    if (!Number.isFinite(input.lastClaimAt) || input.lastClaimAt > input.now) return { eligible: false, reason: "LAST_CLAIM_INVALID" };
    if (input.now - input.lastClaimAt < policy.cooldownMinutes * 60_000) return { eligible: false, reason: "COOLDOWN_ACTIVE" };
  }
  if (input.currentBalanceMinor >= policy.minimumBalanceMinor) return { eligible: false, reason: "BALANCE_ABOVE_THRESHOLD" };
  const dailyRemaining = policy.maxDailyReloadMinor - input.dailyCommittedMinor;
  if (dailyRemaining <= 0) return { eligible: false, reason: "DAILY_LIMIT_REACHED" };
  const requestedMyrMinor = Math.min(
    policy.targetBalanceMinor - input.currentBalanceMinor,
    policy.maxReloadMinor,
    dailyRemaining,
  );
  if (!Number.isSafeInteger(requestedMyrMinor) || requestedMyrMinor <= 0) return { eligible: false, reason: "NO_RELOAD_AMOUNT" };
  const rate = policy.maximumUsdtMyrRate!;
  // Round DOWN to cents against a configured upper FX bound, so MYR spend cannot exceed the approved cap.
  const usdtCents = Math.floor((requestedMyrMinor / 100 / rate) * 100 + 1e-9);
  if (!Number.isSafeInteger(usdtCents) || usdtCents < 100) return { eligible: false, reason: "USDT_AMOUNT_BELOW_MINIMUM" };
  return { eligible: true, requestedMyrMinor, requestedUsdt: (usdtCents / 100).toFixed(2) };
}
