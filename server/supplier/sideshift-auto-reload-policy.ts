export const ACTIVE_CLAIM_STATUSES = ["CLAIMED", "MANUAL_CREATING", "SUPPLIER_SUBMISSION_UNKNOWN", "CREATED", "BROADCAST", "BROADCAST_UNKNOWN", "SIGNING", "MANUAL_REQUIRED", "PAYMENT_CONFIRMED"] as const;
export const ACTIVE_SUPPLIER_RELOAD_STATUSES = ["WAITING_DEPOSIT", "PENDING", "PROCESSING", "REVIEW", "SETTLING", "SETTLED_PENDING_CONFIRMATION", "RECONCILING", "REFUNDING"] as const;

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
    || policy.minimumBalanceMinor <= 0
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



/**
 * Plans a supplier top-up for a paid order even when the normal balance
 * threshold has not been crossed. The normal policy caps, active-claim lock,
 * cooldown and FX ceiling still apply. Partial funding is refused.
 */
export function planSideShiftAutoReloadForRequiredShortfall(
  input: SideShiftAutoReloadPlanInput,
  requiredTopupMinor: number,
): SideShiftAutoReloadPlan {
  if (!validMinor(requiredTopupMinor) || requiredTopupMinor <= 0
    || !validMinor(input.currentBalanceMinor)) {
    return { eligible: false, reason: "ORDER_SHORTFALL_INVALID" };
  }
  try { validateSideShiftAutoReloadPolicy(input.policy); } catch {
    return { eligible: false, reason: "POLICY_INVALID" };
  }
  const minimumTransferMyrMinor = Math.ceil(input.policy.maximumUsdtMyrRate! * 100);
  if (!Number.isSafeInteger(minimumTransferMyrMinor) || minimumTransferMyrMinor <= 0) {
    return { eligible: false, reason: "POLICY_INVALID" };
  }
  const requiredPlanTopupMinor = Math.max(requiredTopupMinor, minimumTransferMyrMinor);
  const requiredTargetBig = BigInt(input.currentBalanceMinor) + BigInt(requiredPlanTopupMinor);
  if (requiredTargetBig > BigInt(Number.MAX_SAFE_INTEGER)) {
    return { eligible: false, reason: "ORDER_SHORTFALL_INVALID" };
  }
  if (input.policy.maxReloadMinor < requiredPlanTopupMinor
    || !validMinor(input.dailyCommittedMinor)
    || input.policy.maxDailyReloadMinor - input.dailyCommittedMinor < requiredPlanTopupMinor) {
    return { eligible: false, reason: "ORDER_SHORTFALL_EXCEEDS_RELOAD_CAP" };
  }

  const forcedMinimum = Math.max(input.policy.minimumBalanceMinor, input.currentBalanceMinor + 1);
  // Treat the configured minimum balance as a post-order safety buffer as well
  // as the normal scheduler threshold. This prevents a paid order from causing
  // a top-up that leaves the supplier wallet exactly at that order's cost.
  // The configured target remains the preferred refill level; the per-reload
  // and daily caps below may reduce the buffer but can never underfund the order.
  const bufferedTargetBig = requiredTargetBig + BigInt(input.policy.minimumBalanceMinor);
  const configuredTargetBig = BigInt(input.policy.targetBalanceMinor);
  const desiredTargetBig = configuredTargetBig > bufferedTargetBig
    ? configuredTargetBig
    : bufferedTargetBig;
  if (desiredTargetBig > BigInt(Number.MAX_SAFE_INTEGER)) {
    return { eligible: false, reason: "ORDER_SHORTFALL_INVALID" };
  }
  const forcedTarget = Number(desiredTargetBig);
  const plan = planSideShiftAutoReload({
    ...input,
    policy: {
      ...input.policy,
      minimumBalanceMinor: forcedMinimum,
      targetBalanceMinor: forcedTarget,
    },
  });
  if (!plan.eligible) return plan;
  if (plan.requestedMyrMinor < requiredPlanTopupMinor) {
    return { eligible: false, reason: "ORDER_SHORTFALL_EXCEEDS_RELOAD_CAP" };
  }
  return plan;
}


export function requiresOperatorAcknowledgementAfterTurnkeySubmitRejection(input: {
  latestClaimStatus: string | null;
  latestClaimErrorCode: string | null;
  latestSigningAttemptAt: Date | null;
  policyUpdatedAt: Date | null;
}) {
  return input.latestClaimStatus === "CANCELLED"
    && Boolean(input.latestClaimErrorCode?.startsWith("TURNKEY_EVM_SUBMIT_REJECTED_"))
    && input.latestSigningAttemptAt !== null
    && input.policyUpdatedAt !== null
    && input.policyUpdatedAt.getTime() <= input.latestSigningAttemptAt.getTime();
}

export function isPublicIpAddress(value: string) {
  const ip = value.trim().toLowerCase();
  if (ip.includes(".")) {
    const parts = ip.split(".");
    if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return false;
    const a = Number(parts[0] ?? -1);
    const b = Number(parts[1] ?? -1);
    const c = Number(parts[2] ?? -1);
    return a !== 0 && a !== 10 && a !== 127 && a < 224
      && !(a === 169 && b === 254)
      && !(a === 172 && b >= 16 && b <= 31)
      && !(a === 192 && b === 168)
      && !(a === 100 && b >= 64 && b <= 127)
      && !(a === 192 && b === 0 && (c === 0 || c === 2))
      && !(a === 198 && (b === 18 || b === 19 || b === 51))
      && !(a === 203 && b === 0);
  }
  if (!ip.includes(":") || !/^[0-9a-f:]+$/.test(ip) || ip === "::" || ip === "::1") return false;
  const first = ip.split(":").find(Boolean);
  if (!first || first.length > 4) return false;
  const firstHextet = Number.parseInt(first, 16);
  return Number.isFinite(firstHextet) && firstHextet >= 0x2000 && firstHextet <= 0x3fff
    && !ip.startsWith("2001:db8:");
}
