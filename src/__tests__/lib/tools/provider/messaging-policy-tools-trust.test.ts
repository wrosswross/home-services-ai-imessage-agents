import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/tools/homeowner/web-research", () => ({ webResearch: { name: "web_research" } }));
vi.mock("@/lib/tools/homeowner/photo-triage", () => ({ photoTriage: { name: "photo_triage" } }));
vi.mock("@/lib/tools/homeowner/find-local-pros", () => ({ findLocalPros: { name: "find_local_pros" } }));
vi.mock("@/lib/tools/homeowner/record-task-fact", () => ({ recordTaskFact: { name: "record_task_fact" } }));
vi.mock("@/lib/tools/homeowner/record-identity", () => ({ recordIdentity: { name: "record_identity" } }));
vi.mock("@/lib/tools/homeowner/request-callback", () => ({ requestCallback: { name: "request_callback" } }));
vi.mock("@/lib/tools/homeowner/request-scope-change", () => ({ requestScopeChange: { name: "request_scope_change" } }));
vi.mock("@/lib/tools/homeowner/get-reviews-digest", () => ({ getReviewsDigest: { name: "get_reviews_digest" } }));
vi.mock("@/lib/tools/homeowner/check-scheduling-availability", () => ({
  checkSchedulingAvailability: { name: "check_scheduling_availability" },
}));
vi.mock("@/lib/tools/homeowner/hold-calendar-slot", () => ({ holdCalendarSlot: { name: "hold_calendar_slot" } }));
vi.mock("@/lib/tools/homeowner/get-provider-service-menu", () => ({
  getProviderServiceMenu: { name: "get_provider_service_menu" },
}));
vi.mock("@/lib/tools/homeowner/get-provider-contact", () => ({
  getProviderContact: { name: "get_provider_contact" },
}));
vi.mock("@/lib/tools/homeowner/offer-provider-email-intro", () => ({
  offerProviderEmailIntro: { name: "offer_provider_email_intro" },
}));
vi.mock("@/lib/tools/homeowner/get-provider-email", () => ({ getProviderEmail: { name: "get_provider_email" } }));
vi.mock("@/lib/tools/homeowner/respond-to-quote", () => ({ respondToQuoteTool: { name: "respond_to_quote" } }));
vi.mock("@/lib/tools/homeowner/lookup-my-bookings", () => ({
  lookupMyBookings: { name: "lookup_my_bookings" },
}));
vi.mock("@/lib/tools/provider/get-today-schedule", () => ({ getTodaySchedule: { name: "get_today_schedule" } }));
vi.mock("@/lib/tools/provider/get-upcoming-bookings", () => ({ getUpcomingBookings: { name: "get_upcoming_bookings" } }));
vi.mock("@/lib/tools/provider/lookup-customer", () => ({ lookupCustomer: { name: "lookup_customer" } }));
vi.mock("@/lib/tools/provider/list-recent-quotes", () => ({ listRecentQuotes: { name: "list_recent_quotes" } }));
vi.mock("@/lib/tools/provider/list-recent-invoices", () => ({ listRecentInvoices: { name: "list_recent_invoices" } }));
vi.mock("@/lib/tools/provider/get-service-menu", () => ({ getServiceMenu: { name: "get_service_menu" } }));
vi.mock("@/lib/tools/provider/get-business-snapshot", () => ({ getBusinessSnapshot: { name: "get_business_snapshot" } }));
vi.mock("@/lib/tools/provider/get-profit-breakdown", () => ({ getProfitBreakdown: { name: "get_profit_breakdown" } }));
vi.mock("@/lib/tools/provider/get-revenue-by-customer", () => ({
  getRevenueByCustomerTool: { name: "get_revenue_by_customer" },
}));
vi.mock("@/lib/tools/provider/get-storefront-views", () => ({ getStorefrontViews: { name: "get_storefront_views" } }));
vi.mock("@/lib/tools/provider/get-crew-payouts", () => ({ getCrewCosts: { name: "get_crew_costs" } }));
vi.mock("@/lib/tools/provider/get-crew-payroll", () => ({ getCrewPayroll: { name: "get_crew_payroll" } }));
vi.mock("@/lib/tools/provider/get-crew-schedule", () => ({ getCrewSchedule: { name: "get_crew_schedule", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/mark-crew-paid", () => ({ markCrewPaid: { name: "mark_crew_paid", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/assign-crew-to-job", () => ({ assignCrewToJob: { name: "assign_crew_to_job", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/get-crew-roster", () => ({ getCrewRoster: { name: "get_crew_roster" } }));
vi.mock("@/lib/tools/provider/record-provider-fact", () => ({ recordProviderFact: { name: "record_provider_fact" } }));
vi.mock("@/lib/tools/provider/get-inbox-briefing", () => ({ getInboxBriefingTool: { name: "get_inbox_briefing" } }));
vi.mock("@/lib/tools/provider/list-needs-you", () => ({ listNeedsYou: { name: "list_needs_you" } }));
vi.mock("@/lib/tools/provider/list-unread-customer-threads", () => ({
  listUnreadCustomerThreadsTool: { name: "list_unread_customer_threads" },
}));
vi.mock("@/lib/tools/provider/todo/get-todo-list", () => ({ getTodoList: { name: "get_todo_list" } }));
vi.mock("@/lib/tools/provider/todo/focus-todo-item", () => ({ focusTodoItem: { name: "focus_todo_item" } }));
vi.mock("@/lib/tools/provider/todo/update-todo-item", () => ({ updateTodoItem: { name: "update_todo_item" } }));
vi.mock("@/lib/tools/provider/create-quote", () => ({ createQuote: { name: "create_quote" } }));
vi.mock("@/lib/tools/provider/create-invoice", () => ({ createInvoice: { name: "create_invoice" } }));
vi.mock("@/lib/tools/provider/send-quote", () => ({ sendQuote: { name: "send_quote" } }));
vi.mock("@/lib/tools/provider/send-invoice", () => ({ sendInvoice: { name: "send_invoice" } }));
vi.mock("@/lib/tools/provider/record-payment", () => ({ recordPayment: { name: "record_payment" } }));
vi.mock("@/lib/tools/provider/draft-quote", () => ({ draftQuote: { name: "draft_quote" } }));
vi.mock("@/lib/tools/provider/draft-invoice", () => ({ draftInvoice: { name: "draft_invoice" } }));
vi.mock("@/lib/tools/provider/set-quote-scheduling", () => ({ setQuoteScheduling: { name: "set_quote_scheduling" } }));
vi.mock("@/lib/tools/provider/mark-job-status", () => ({ markJobStatus: { name: "mark_job_status" } }));
vi.mock("@/lib/tools/crew/report-job-execution", () => ({ reportJobExecution: { name: "report_job_execution" } }));
vi.mock("@/lib/tools/provider/update-availability", () => ({ updateAvailability: { name: "update_availability" } }));
vi.mock("@/lib/tools/provider/get-availability", () => ({ getAvailability: { name: "get_availability" } }));
vi.mock("@/lib/tools/provider/get-todo-list", () => ({ getTodoList: { name: "get_todo_list" } }));
vi.mock("@/lib/tools/provider/advance-todo", () => ({ advanceTodo: { name: "advance_todo" } }));
vi.mock("@/lib/tools/provider/record-client-note", () => ({ recordClientNote: { name: "record_client_note" } }));
vi.mock("@/lib/tools/provider/add-job-expense", () => ({ addJobExpense: { name: "add_job_expense" } }));
vi.mock("@/lib/tools/provider/allocate-expense-across-jobs", () => ({
  allocateExpenseAcrossJobs: { name: "allocate_expense_across_jobs" },
}));
vi.mock("@/lib/tools/provider/get-expense-summary", () => ({ getExpenseSummary: { name: "get_expense_summary" } }));
vi.mock("@/lib/tools/provider/extract-quote-line-items", () => ({
  extractQuoteLineItems: { name: "extract_quote_line_items" },
}));
vi.mock("@/lib/tools/provider/import-customer-spreadsheet", () => ({
  importCustomerSpreadsheet: { name: "import_customer_spreadsheet" },
}));
vi.mock("@/lib/tools/provider/undo-import", () => ({ undoImport: { name: "undo_import" } }));
vi.mock("@/lib/tools/provider/update-customer-contact", () => ({
  updateCustomerContact: { name: "update_customer_contact" },
}));
vi.mock("@/lib/tools/provider/update-email-settings", () => ({ updateEmailSettings: { name: "update_email_settings" } }));
vi.mock("@/lib/tools/provider/send-calendar-invite", () => ({ sendCalendarInvite: { name: "send_calendar_invite" } }));
vi.mock("@/lib/tools/provider/reschedule-calendar-invite", () => ({
  rescheduleCalendarInvite: { name: "reschedule_calendar_invite" },
}));
vi.mock("@/lib/tools/provider/cancel-calendar-invite", () => ({
  cancelCalendarInvite: { name: "cancel_calendar_invite" },
}));
vi.mock("@/lib/tools/provider/lock-standing-plan", () => ({ lockStandingPlan: { name: "lock_standing_plan" } }));
vi.mock("@/lib/tools/provider/move-booked-job", () => ({ moveBookedJob: { name: "move_booked_job" } }));
vi.mock("@/lib/tools/provider/update-job-price", () => ({ updateJobPrice: { name: "update_job_price" } }));
vi.mock("@/lib/tools/provider/draft-seasonal-outreach", () => ({
  draftSeasonalOutreach: { name: "draft_seasonal_outreach" },
}));
vi.mock("@/lib/tools/provider/approve-outreach", () => ({ approveOutreach: { name: "approve_outreach" } }));
vi.mock("@/lib/tools/provider/manage-suppression", () => ({ manageSuppression: { name: "manage_suppression" } }));
vi.mock("@/lib/tools/provider/get-email-stats", () => ({ getEmailStats: { name: "get_email_stats" } }));
vi.mock("@/lib/tools/provider/send-review-request", () => ({
  sendReviewRequestTool: { name: "send_review_request" },
}));
vi.mock("@/lib/tools/provider/relay-to-customer", () => ({ relayToCustomer: { name: "relay_to_customer" } }));
vi.mock("@/lib/tools/provider/relay-to-crew", () => ({ relayToCrew: { name: "relay_to_crew" } }));
vi.mock("@/lib/tools/provider/recall-customer", () => ({ recallCustomer: { name: "recall_customer" } }));
vi.mock("@/lib/tools/provider/share-email-thread-with-provider", () => ({
  shareEmailThreadWithProvider: { name: "share_email_thread_with_provider" },
}));
vi.mock("@/lib/tools/provider/get-messaging-policy", () => ({
  getMessagingPolicy: { name: "get_messaging_policy" },
}));
vi.mock("@/lib/tools/provider/explain-suppression", () => ({
  explainSuppression: { name: "explain_suppression" },
}));
vi.mock("@/lib/tools/provider/propose-settings-change", () => ({
  proposeSettingsChange: { name: "propose_settings_change" },
}));
vi.mock("@/lib/tools/parent/get-minor-schedule", () => ({ getMinorSchedule: { name: "get_minor_schedule" } }));
vi.mock("@/lib/tools/parent/get-minor-next-job", () => ({ getMinorNextJob: { name: "get_minor_next_job" } }));
vi.mock("@/lib/tools/parent/get-minor-earnings-summary", () => ({
  getMinorEarningsSummary: { name: "get_minor_earnings_summary" },
}));
vi.mock("@/lib/tools/parent/get-minor-job-history", () => ({ getMinorJobHistory: { name: "get_minor_job_history" } }));
vi.mock("@/lib/tools/parent/get-minor-status", () => ({ getMinorStatus: { name: "get_minor_status" } }));

import { composeTools } from "@/lib/tools/compose";

const SETTINGS_TOOLS = [
  "get_messaging_policy",
  "explain_suppression",
  "propose_settings_change",
] as const;

describe("messaging policy tools trust boundary", () => {
  it("composes the three tools only for provider_dm + role=provider", () => {
    const providerNames = composeTools("provider_dm", null, "provider").map(
      (tool) => tool.name,
    );
    for (const name of SETTINGS_TOOLS) {
      expect(providerNames).toContain(name);
    }
  });

  it("does not compose them in any non-provider mode", () => {
    const foreign = [
      ...composeTools("homeowner_dm", null, "homeowner"),
      ...composeTools("crew_dm", null, "crew"),
      ...composeTools("team_group", null, "crew"),
      ...composeTools("customer_group", null, "homeowner"),
      ...composeTools("customer_group", null, "provider"),
      ...composeTools("parent_dm", null, "parent"),
      ...composeTools("provider_dm", null, "homeowner"),
    ].map((tool) => tool.name);

    for (const name of SETTINGS_TOOLS) {
      expect(foreign).not.toContain(name);
    }
  });
});
