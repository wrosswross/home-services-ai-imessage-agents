// Corrections track: a wrong expense is fixed in place ("the gas was $42, not
// $24"). Village makes the change; the P&L follows.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { EXPENSE_LOOKBACK_DAYS, findRecentExpenses, type RecentExpense } from "@/lib/provider/correction-targets";
import { formatCents } from "@/lib/provider/open-invoices";
import { formatRecordResult } from "@/lib/tools/shared/record-result";
import { patchExpense, recordsEditKey } from "@/lib/village/records-client";

const ymd = (d: Date): string => d.toISOString().slice(0, 10);

export const describeExpense = (e: RecentExpense): string =>
  `"${e.name}" ${formatCents(e.amountCents)} on ${ymd(e.expenseDate)} (expenseId ${e.id})`;

/** One expense, or the question to ask. */
export async function pickExpense(
  tenantId: string,
  query: { expenseId?: string; name?: string; amountCents?: number },
): Promise<RecentExpense | { ask: string } | { none: string }> {
  if (!query.expenseId && !query.name && query.amountCents == null) {
    return { ask: "ASK FIRST: nothing was changed. Ask which expense (what it was for, or the amount)." };
  }
  const rows = await findRecentExpenses(tenantId, {
    id: query.expenseId,
    name: query.name,
    amountCents: query.amountCents,
  });
  if (rows.length === 1) return rows[0]!;
  if (rows.length === 0) {
    return {
      none: query.expenseId
        ? "That expense wasn't found."
        : `No expense like that in the last ${EXPENSE_LOOKBACK_DAYS} days. Older ones can be fixed in the app under Expenses.`,
    };
  }
  return {
    ask:
      `ASK FIRST: nothing was changed. More than one expense matches: ${rows.map(describeExpense).join("; ")}. ` +
      "Ask the owner which one, then call again with its expenseId.",
  };
}

export const expenseTargetParams = {
  expenseId: z.string().optional().describe("Only from an earlier ASK FIRST list."),
  name: z.string().optional().describe("Words from what it was for, as saved, e.g. 'gas' or 'mulch'"),
  amountCents: z.number().int().positive().optional().describe("The amount AS SAVED (the wrong one), in CENTS"),
};

export const updateExpense = createTool({
  name: "update_expense",
  description:
    "Fix an expense already logged: amount, what it was for, or the date. " +
    "Find it by what it was for and/or the amount as it was saved; pass the new values separately. " +
    "Use this for \"the gas was $42, not $24\" instead of logging a second expense.",
  parameters: z.object({
    ...expenseTargetParams,
    newAmountCents: z.number().int().positive().optional().describe("CENTS"),
    newName: z.string().max(200).optional(),
    newDate: z.string().optional().describe("YYYY-MM-DD"),
    notes: z.string().max(500).optional(),
  }),
  handler: async (input): Promise<string> => {
    const ctx = requireCtx();
    const target = await pickExpense(ctx.tenantId, input);
    if ("ask" in target) return target.ask;
    if ("none" in target) return `${target.none} Nothing was changed.`;

    const patch = {
      ...(input.newAmountCents ? { amountCents: input.newAmountCents } : {}),
      ...(input.newName ? { name: input.newName } : {}),
      ...(input.newDate ? { expenseDate: input.newDate } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
    };
    if (Object.keys(patch).length === 0) return "What should change on the expense?";

    const res = await patchExpense(ctx.tenantId, target.id, patch, recordsEditKey("expenses.update"));
    if (!res.ok) {
      return formatRecordResult({
        ok: false,
        summary: `"${target.name}" was not changed: ${res.error}`,
        record: null,
        customerNotified: null,
      });
    }
    const e = res.expense;
    return formatRecordResult({
      ok: true,
      summary: `Fixed the expense: "${e.name}" ${formatCents(e.amountCents)} on ${e.expenseDate.slice(0, 10)} (was "${target.name}" ${formatCents(target.amountCents)} on ${ymd(target.expenseDate)}).`,
      record: { expenseId: e.id, amountCents: e.amountCents, previousAmountCents: target.amountCents, expenseDate: e.expenseDate },
      customerNotified: null,
      next: "Confirm the change in one line.",
    });
  },
});
