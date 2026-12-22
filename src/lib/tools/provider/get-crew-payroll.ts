/**
 * What the owner owes their crew and for which jobs. Reads Village payroll
 * through the signed crew API so the answer matches Crew > Payroll in the app
 * and the Claude connector to the cent (proposed hours are not owed until the
 * owner approves them; only active crew; job-date windows in the provider's
 * timezone). Distinct from get_crew_costs, which charts P&L crew expenses.
 */

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { buildColumnFromLabeled } from "@/lib/provider/analytics-chart-data";
import { CREW_PAY_WINDOWS, fetchVillageCrewPay } from "@/lib/crew/village-crew";
import { formatToolFailed } from "@/lib/tools/shared/format-tool-result";
import {
  toolResultWithUi,
  type ToolHandlerResult,
} from "@/lib/tools/shared/tool-ui-output";

const DATE_KEY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

/** Older prompts and evals used all_outstanding; keep accepting it. */
const WINDOW_INPUTS = [...CREW_PAY_WINDOWS, "all_outstanding"] as const;

export const getCrewPayroll = createTool({
  name: "get_crew_payroll",
  description:
    "What the owner owes their crew and for which jobs, the same numbers as Crew > Payroll in the app. " +
    "Use for 'how much do I owe my crew', 'what do I owe Alex', 'who got paid', or reconciling pay by job. " +
    "Default window=outstanding is everything still owed, any date. Use this_week, last_week, this_month, " +
    "last_month, last_30_days, or range (from/to) to also see what was paid. " +
    "It also lists pay waiting on the owner to approve hours, and finished jobs payroll skips because the crew part was never marked done. " +
    "Relay the returned text as written. Do NOT use get_crew_costs or get_expense_summary for this.",
  parameters: z.object({
    window: z
      .enum(WINDOW_INPUTS)
      .default("outstanding")
      .describe(
        "outstanding = everything still owed (use for 'how much do I owe'). Named windows and range show owed and paid by job date.",
      ),
    from: DATE_KEY.optional().describe("First job day for window=range (YYYY-MM-DD)"),
    to: DATE_KEY.optional().describe("Last job day for window=range (YYYY-MM-DD). Defaults to today."),
    memberName: z
      .string()
      .max(100)
      .optional()
      .describe("Optional crew member name (full or first name) to filter"),
  }),
  handler: async ({ window, from, to, memberName }, _opts): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    // Owner-only data. compose only offers this tool in provider_dm with
    // role=provider; refuse anyway so a mis-composed registry can't leak pay.
    if (ctx.mode !== "provider_dm" || ctx.role !== "provider") {
      return formatToolFailed("Crew pay is only available to the business owner.");
    }

    const result = await fetchVillageCrewPay({
      providerProfileId: ctx.tenantId,
      window: window === "all_outstanding" ? "outstanding" : window,
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(memberName?.trim() ? { memberName: memberName.trim() } : {}),
    });
    if (!result.ok) {
      return formatToolFailed(
        result.status === 400
          ? result.error
          : "I couldn't reach payroll just now. The numbers are in Crew > Payroll in the Village app.",
      );
    }

    const owedRows = result.members
      .filter((m) => m.owedCents > 0)
      .map((m) => ({ label: m.name, totalCents: m.owedCents }));
    const chart = owedRows.length > 0 ? buildColumnFromLabeled("Crew owed", owedRows) : null;
    return chart ? toolResultWithUi(result.text, chart) : result.text;
  },
});
