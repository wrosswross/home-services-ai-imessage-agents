import type { CardKind } from "@/lib/tools/shared/card-payload";

/**
 * Card kinds each tool can attach in app chat, for `docs/tools.md`
 * (`pnpm docs:tools`). Tools not listed answer in text only.
 * `tool-card-kinds.test.ts` fails when a tool attaches a card but is missing here.
 */
export const TOOL_CARD_KINDS: Readonly<Record<string, readonly CardKind[]>> = {
  draft_quote: ["record"],
  draft_invoice: ["record"],
  lookup_customer: ["record"],
  get_customer_summary: ["list"],
  list_recent_invoices: ["list"],
  list_recent_quotes: ["list"],
  get_upcoming_bookings: ["list"],
  get_today_schedule: ["day"],
  get_job_detail: ["record"],
  get_lead: ["record"],
  set_lead_status: ["record"],
  undo_lead_status: ["record"],
  fix_lead_form_match: ["record"],
  get_lead_funnel: ["funnel"],
  get_business_snapshot: ["metric", "chart"],
  get_revenue_by_customer: ["chart"],
  get_profit_breakdown: ["chart"],
  get_storefront_views: ["chart"],
  get_expense_summary: ["chart"],
  get_crew_costs: ["chart"],
  get_crew_payroll: ["chart"],
  get_todo_list: ["todo_list"],
  update_todo_item: ["todo_list"],
  focus_todo_item: ["todo_focus"],
  plan_renewals: ["renewal"],
};

/** The "returns card kind" cell for one tool in docs/tools.md. */
export function toolCardKindsLabel(toolName: string): string {
  const kinds = TOOL_CARD_KINDS[toolName];
  if (!kinds || kinds.length === 0) return "";
  return kinds.map((kind) => `\`${kind}\``).join(", ");
}
