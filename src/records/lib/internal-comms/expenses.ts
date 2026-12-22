// Expense corrections for agents (Vinny): fix the amount, name, date, job or
// category, or delete one logged by mistake. Same functions as the
// dashboard's editor (src/lib/expenses/write.ts).

import { z } from "zod";

import { deleteExpenseForProvider, updateExpenseForProvider } from "@/records/lib/expenses/write";
import { contractError, contractResult, firstIssue, type InternalTenant } from "@/records/lib/internal-comms/route";
import type { RouteResult } from "@/records/lib/server/route-result";
import { hasProviderPlanFeature } from "@/records/lib/tier/features";
import { getProviderPlanAccess } from "@/records/lib/tier/provider-access";

export const patchExpenseBodySchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    amountCents: z.number().int().min(0).optional(),
    expenseDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    bookingId: z.string().uuid().nullable().optional(),
    notes: z.string().max(500).nullable().optional(),
    category: z.string().max(40).optional(),
    customCategory: z.string().max(60).nullable().optional(),
  })
  .refine((d) => Object.values(d).some((v) => v !== undefined), { message: "Nothing to change" });

async function expensesAllowed(tenant: InternalTenant): Promise<RouteResult | null> {
  const access = await getProviderPlanAccess(tenant.userId);
  return hasProviderPlanFeature(access, "expenses")
    ? null
    : contractError("plan_limit", "Expenses are not available on this plan", 403);
}

const serialize = (e: { expenseDate: Date; createdAt: Date } & Record<string, unknown>) => ({
  ...e,
  expenseDate: e.expenseDate.toISOString().slice(0, 10),
  createdAt: e.createdAt.toISOString(),
});

/** PATCH /api/internal/comms/expenses/:id */
export async function patchExpenseForTenant(tenant: InternalTenant, id: string, raw: unknown): Promise<RouteResult> {
  const denied = await expensesAllowed(tenant);
  if (denied) return denied;
  const parsed = patchExpenseBodySchema.safeParse(raw);
  if (!parsed.success) return contractError("invalid", firstIssue(parsed.error.issues), 400);
  const result = await updateExpenseForProvider(tenant.providerProfileId, id, parsed.data);
  if (!result.ok) {
    return result.status === 404
      ? contractError("not_found", "Expense not found", 404)
      : contractError("invalid", result.error, 400);
  }
  return contractResult({ expense: serialize(result.expense) });
}

/** DELETE /api/internal/comms/expenses/:id */
export async function deleteExpenseForTenant(tenant: InternalTenant, id: string): Promise<RouteResult> {
  const denied = await expensesAllowed(tenant);
  if (denied) return denied;
  const result = await deleteExpenseForProvider(tenant.providerProfileId, id);
  if (!result.ok) return contractError("not_found", "Expense not found", 404);
  return contractResult({ deleted: true, expense: serialize(result.expense) });
}
