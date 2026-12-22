import { createHash } from "node:crypto";
import type { PayrollReconcileAction } from "@/records/lib/crew/payroll-reconciliation";

/** Server-only. Do not import from client components. */
export function hashPayrollReconcileRequest(input: {
  action: PayrollReconcileAction;
  dispatchIds: string[];
  hoursWorked?: number;
  reason?: string;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        action: input.action,
        dispatchIds: [...input.dispatchIds].sort(),
        hoursWorked: input.hoursWorked ?? null,
        reason: input.reason?.trim() ?? null,
      }),
    )
    .digest("hex");
}
