export type SupplierOrderManualOverrideSnapshot = {
  state: string;
  upstreamOrderId: string | null;
  submittedAt: Date | number | null;
  lastErrorCode?: string | null;
};

/**
 * Switching to manual fulfilment is safe when the supplier task was never
 * submitted, when it failed before submission, or when the supplier's order
 * detail API explicitly confirmed that an existing upstream order is terminal.
 *
 * A task that is merely uncertain, processing, or has an unverified upstream
 * order must never be overridden: it may still deliver and charge.
 */
export function canSafelyStopSupplierOrderForManualFulfilment(
  task: SupplierOrderManualOverrideSnapshot,
): boolean {
  if (
    task.state === "failed" &&
    task.lastErrorCode?.startsWith("supplier_upstream_order_terminal:")
  ) {
    return true;
  }
  if (task.upstreamOrderId) return false;
  if (task.state === "failed") return true;
  return task.state === "pending" && task.submittedAt == null;
}
