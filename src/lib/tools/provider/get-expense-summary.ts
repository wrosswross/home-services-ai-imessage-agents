// get_expense_summary - read-only totals for the provider's logged expenses,
// broken down by category and by job. Shares the same bookingIdentifier
// resolution shape as add_job_expense ("today"/"current job", a booking UUID,
// or a customer name).

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { buildCategoryPieChart } from "@/lib/provider/analytics-chart-data";
import { buildChartWindow } from "@/lib/provider/chart-windows";
import { bookingIdentifiersForCustomer } from "@/lib/provider/customer-booking-identifiers";
import * as providerData from "@/lib/provider/provider-data";
import {
  toolResultWithUi,
  type ToolHandlerResult,
} from "@/lib/tools/shared/tool-ui-output";

const EXPENSE_CATEGORIES = [
  "materials", "equipment", "transport", "supplies", "crew", "other",
] as const;

const WINDOW_VALUES = [
  "this_week",
  "this_month",
  "last_month",
  "last_30_days",
  "this_year",
] as const;

function formatMoney(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

type BookingResolution = { bookingId: string } | { error: string };

// Mirrors add_job_expense's bookingIdentifier resolution: "today"/"current
// job" (tenant-wide next active booking), a booking UUID, or a customer name
// (that customer's own next active booking).
async function resolveBookingIdentifier(
  tenantId: string,
  bookingIdentifier: string,
): Promise<BookingResolution> {
  const lower = bookingIdentifier.toLowerCase();
  if (lower === "today" || lower === "current" || lower === "current job" || lower === "this job") {
    const next = await providerData.getNextActiveBooking(tenantId);
    if (!next) return { error: "No current job found to filter by." };
    return { bookingId: next.id };
  }

  if (/^[0-9a-f-]{36}$/.test(bookingIdentifier)) {
    return { bookingId: bookingIdentifier };
  }

  const customers = await providerData.lookupCustomer(tenantId, { name: bookingIdentifier });
  if (customers.length > 1) {
    const names = customers
      .map((c) => [c.firstName, c.lastName].filter(Boolean).join(" ") || "an unnamed customer")
      .join(", ");
    return { error: `I found more than one customer matching "${bookingIdentifier}" (${names}). Which one did you mean.` };
  }
  if (customers.length === 1) {
    const customer = customers[0]!;
    const next = await providerData.getNextActiveBookingForCustomer(
      tenantId,
      bookingIdentifiersForCustomer(customer),
    );
    if (!next) return { error: `No active job found for "${bookingIdentifier}".` };
    return { bookingId: next.id };
  }

  return { error: `No customer or job found matching "${bookingIdentifier}".` };
}

export const getExpenseSummary = createTool({
  name: "get_expense_summary",
  description:
    "Return a totals summary of the provider's logged expenses for a time window, broken down " +
    "by category and by job. Optionally filter to a single job with bookingIdentifier or a " +
    "single category. Use when the provider asks how much they've spent, expense totals, or " +
    "a cost breakdown. For 'recent' questions prefer window=last_30_days (not this_month). " +
    "Do NOT use this for crew payroll / who got paid / outstanding crew pay — use get_crew_payroll. " +
    "For accrued crew P&L cost charts use get_crew_costs.",
  parameters: z.object({
    window: z
      .enum(WINDOW_VALUES)
      .default("last_30_days")
      .describe("Time window for the summary. Prefer last_30_days for 'recent'."),
    bookingIdentifier: z.string().optional().describe(
      "Customer name, booking ID, or 'today'/'current job' to filter to a single job. " +
      "Omit to include all jobs.",
    ),
    category: z.enum(EXPENSE_CATEGORIES).optional().describe(
      "Filter to a single expense category. Omit to include all categories.",
    ),
  }),
  handler: async ({ window, bookingIdentifier, category }, _opts): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();

    // runAgentLoop can bypass Zod validation, so re-check enum membership
    // defensively rather than trusting the input shape (matches list_recent_quotes).
    type ExpenseWindow = (typeof WINDOW_VALUES)[number];
    const resolvedWindow: ExpenseWindow = WINDOW_VALUES.includes(window as ExpenseWindow)
      ? (window as ExpenseWindow)
      : "last_30_days";
    const resolvedCategory = category && EXPENSE_CATEGORIES.includes(category as typeof EXPENSE_CATEGORIES[number])
      ? category
      : undefined;

    const now = new Date();
    const { start, end, label } = buildChartWindow(resolvedWindow, now);

    let bookingId: string | null = null;
    if (bookingIdentifier) {
      const resolved = await resolveBookingIdentifier(ctx.tenantId, bookingIdentifier);
      if ("error" in resolved) return resolved.error;
      bookingId = resolved.bookingId;
    }

    const summary = await providerData.getExpenseSummary(ctx.tenantId, start, end, {
      bookingId,
      category: resolvedCategory ?? null,
    });

    if (summary.count === 0) {
      const scopeNote = [
        bookingIdentifier ? "for that job" : null,
        resolvedCategory ? `in ${resolvedCategory}` : null,
      ].filter(Boolean).join(" ");
      return `No expenses logged for ${label}${scopeNote ? ` ${scopeNote}` : ""}.`;
    }

    const lines: string[] = [
      `Expense summary for ${label}: ${formatMoney(summary.totalCents)} across ${summary.count} ` +
      `expense${summary.count === 1 ? "" : "s"}.`,
    ];

    lines.push("By category:");
    for (const c of summary.byCategory) {
      lines.push(`  - ${c.category}: ${formatMoney(c.totalCents)} (${c.count})`);
    }

    if (!bookingId && summary.byJob.length > 0) {
      lines.push("By job:");
      for (const j of summary.byJob) {
        const jobLabel = [j.customerFirstName, j.customerLastName].filter(Boolean).join(" ") || "Unattached job";
        lines.push(`  - ${jobLabel}: ${formatMoney(j.totalCents)} (${j.count})`);
      }
    }

    const text = lines.join("\n");
    const pie = !resolvedCategory
      ? buildCategoryPieChart(
          `Expenses by category · ${label}`,
          summary.byCategory.map((c) => ({
            label: c.category,
            totalCents: c.totalCents,
          })),
        )
      : null;

    return pie ? toolResultWithUi(text, pie) : text;
  },
});
