// Corrections track: an expense logged by mistake (a duplicate, the wrong
// business) comes off the books through Village.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { formatCents } from "@/lib/provider/open-invoices";
import { expenseTargetParams, pickExpense } from "@/lib/tools/provider/update-expense";
import { formatRecordResult } from "@/lib/tools/shared/record-result";
import { deleteExpense as deleteVillageExpense, recordsIdempotencyKey } from "@/lib/village/records-client";

export const deleteExpense = createTool({
  name: "delete_expense",
  description:
    "Delete an expense that shouldn't be on the books: a duplicate, or one logged by mistake. " +
    "Not for a wrong amount or date: use update_expense. Only when the owner asked to remove it.",
  parameters: z.object(expenseTargetParams),
  handler: async (input): Promise<string> => {
    const ctx = requireCtx();
    const target = await pickExpense(ctx.tenantId, input);
    if ("ask" in target) return target.ask;
    if ("none" in target) return `${target.none} Nothing was deleted.`;

    // Keyed to this expense: a retried step replays the delete instead of
    // getting "not found" and telling the owner it failed.
    const res = await deleteVillageExpense(
      ctx.tenantId,
      target.id,
      recordsIdempotencyKey("expenses.delete", { c: ctx.conversationId, id: target.id }),
    );
    if (!res.ok) {
      return formatRecordResult({
        ok: false,
        summary: `"${target.name}" was not deleted: ${res.error}`,
        record: null,
        customerNotified: null,
      });
    }
    return formatRecordResult({
      ok: true,
      summary: `Deleted the expense "${target.name}" ${formatCents(target.amountCents)}.`,
      record: { expenseId: target.id, deleted: true },
      customerNotified: null,
      next: "Confirm in one line.",
    });
  },
});
