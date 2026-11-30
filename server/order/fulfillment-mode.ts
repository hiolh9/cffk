export type SupplierOrderManualOverrideSnapshot = {
  state: string;
  upstreamOrderId: string | null;
  submittedAt: Date | number | null;
};

/**
 * Switching to manual fulfilment is safe only when the supplier task has not
 * been submitted upstream. A terminal, definitively failed task is also safe
 * to replace with a manual fulfilment attempt.
 */
export function canSafelyStopSupplierOrderForManualFulfilment(
  task: SupplierOrderManualOverrideSnapshot,
): boolean {
  if (task.upstreamOrderId) return false;
  if (task.state === "failed") return true;
  return task.state === "pending" && task.submittedAt == null;
}
