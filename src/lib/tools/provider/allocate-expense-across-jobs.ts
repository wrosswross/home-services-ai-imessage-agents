import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { logger } from "@/lib/logger";
import * as publicWrite from "@/lib/provider/public-write";
import {
  formatJobSetPreview,
  resolveExpenseJobSet,
  splitAmountEven,
  splitAmountWeighted,
} from "@/lib/tools/provider/resolve-expense-job-set";

const jobSelectorSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("date_range"),
    startIso: z.string().describe("Range start as ISO 8601 (resolve 'this week' etc. before calling)"),
    endIso: z.string().describe("Range end as ISO 8601"),
  }),
  z.object({
    type: z.literal("customers"),
    names: z.array(z.string()).min(1).describe("Customer first names or full names, e.g. ['Stacy', 'Karen']"),
  }),
  z.object({
    type: z.literal("booking_ids"),
    ids: z.array(z.string().uuid()).min(1).describe("Explicit booking UUIDs"),
  }),
]);

export const allocateExpenseAcrossJobs = createTool({
  name: "allocate_expense_across_jobs",
  description:
    "Split an expense evenly or by job weight across a specific set of bookings. " +
    "Always resolve WHICH jobs with jobSelector first. " +
    "On the first call (confirmed=false), echo the resolved set and ask the provider to confirm. " +
    "Only call with confirmed=true after the provider says yes.",
  parameters: z.object({
    amountCents: z.number().int().positive().describe(
      "Total expense in CENTS as an integer, e.g. $150 → 15000. Do NOT pass dollars.",
    ),
    name: z.string().optional().describe("Merchant or expense label"),
    category: z
      .enum(["materials", "equipment", "transport", "supplies", "crew", "other"])
      .optional(),
    notes: z.string().optional(),
    splitMethod: z.enum(["even", "weighted"]).default("even"),
    jobSelector: jobSelectorSchema,
    confirmed: z
      .boolean()
      .optional()
      .default(false)
      .describe("Set true only after the provider confirms the resolved job set"),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const {
      amountCents,
      name,
      category,
      notes,
      splitMethod,
      jobSelector,
      confirmed,
    } = input;

    const resolved = await resolveExpenseJobSet(ctx.tenantId, jobSelector);
    if (!resolved.ok) {
      return resolved.disambiguation ?? `Could not resolve jobs (${resolved.reason}).`;
    }

    const bookings = resolved.bookings;

    if (bookings.length <= 1) {
      const count = bookings.length;
      return count === 0
        ? "No jobs matched that selection. Try a wider date range or different customers."
        : `Only one job matched (${formatJobSetPreview(bookings)}). ` +
          "Use add_job_expense to put it on that job, or pick a wider set.";
    }

    const labels = formatJobSetPreview(bookings);
    const perJobPreview =
      splitMethod === "even"
        ? `$${(Math.floor(amountCents / bookings.length) / 100).toFixed(2)} each (even split)`
        : "proportional to quoted job amounts";

    if (!confirmed) {
      return (
        `Splitting $${(amountCents / 100).toFixed(2)} across ${bookings.length} jobs ` +
        `(${labels}) = ${perJobPreview}. Good?`
      );
    }

    const expenseName = name?.trim() || "Expense";
    const expenseCategory = category ?? "other";
    const expenseDate = new Date().toISOString().slice(0, 10);

    const weights = bookings.map((b) => b.quotedAmountCents ?? 1);
    const parts =
      splitMethod === "weighted"
        ? splitAmountWeighted(amountCents, weights)
        : splitAmountEven(amountCents, bookings.length);

    const writtenIds: string[] = [];

    for (let i = 0; i < bookings.length; i++) {
      const booking = bookings[i]!;
      const shareCents = parts[i] ?? 0;
      if (shareCents <= 0) continue;

      try {
        const row = await publicWrite.addJobExpense({
          tenantId: ctx.tenantId,
          bookingId: booking.id,
          name: expenseName,
          amountCents: shareCents,
          category: expenseCategory,
          notes: notes ?? null,
          receiptUrl: null,
          expenseDate,
        });
        writtenIds.push(row.id);
      } catch (err) {
        logger.warn("allocate_expense_across_jobs.write_failed", {
          bookingId: booking.id,
          err: String(err),
        });
        return (
          `FAILED: wrote ${writtenIds.length} of ${bookings.length} rows before an error. ` +
          "Check the log and retry the remainder manually."
        );
      }
    }

    const totalWritten = parts.reduce((sum, p) => sum + p, 0);
    return (
      `Logged $${(amountCents / 100).toFixed(2)} split across ${writtenIds.length} jobs ` +
      `(${labels}). ${writtenIds.length} expense rows, total ${totalWritten} cents reconciled.`
    );
  },
});
