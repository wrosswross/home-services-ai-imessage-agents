// Tests for composeTools. We mock all individual tool modules so the test
// doesn't need real env vars (tools import claude/env transitively).

import { describe, it, expect, vi } from "vitest";

// Mock all homeowner tools.
vi.mock("@/lib/tools/homeowner/web-research", () => ({
  webResearch: { name: "web_research" },
}));
vi.mock("@/lib/tools/homeowner/photo-triage", () => ({
  photoTriage: { name: "photo_triage" },
}));
vi.mock("@/lib/tools/homeowner/find-local-pros", () => ({
  findLocalPros: { name: "find_local_pros" },
}));
vi.mock("@/lib/tools/homeowner/record-task-fact", () => ({
  recordTaskFact: { name: "record_task_fact" },
}));
vi.mock("@/lib/tools/homeowner/record-identity", () => ({
  recordIdentity: { name: "record_identity" },
}));
vi.mock("@/lib/tools/homeowner/request-callback", () => ({
  requestCallback: { name: "request_callback" },
}));
vi.mock("@/lib/tools/homeowner/request-scope-change", () => ({
  requestScopeChange: { name: "request_scope_change" },
}));
vi.mock("@/lib/tools/homeowner/get-reviews-digest", () => ({
  getReviewsDigest: { name: "get_reviews_digest" },
}));
vi.mock("@/lib/tools/homeowner/check-scheduling-availability", () => ({
  checkSchedulingAvailability: { name: "check_scheduling_availability" },
}));
vi.mock("@/lib/tools/homeowner/hold-calendar-slot", () => ({
  holdCalendarSlot: { name: "hold_calendar_slot" },
}));
vi.mock("@/lib/tools/homeowner/request-quoted-time", () => ({
  requestQuotedTime: { name: "request_quoted_time" },
}));
vi.mock("@/lib/tools/homeowner/get-provider-service-menu", () => ({
  getProviderServiceMenu: { name: "get_provider_service_menu" },
}));
vi.mock("@/lib/tools/homeowner/get-provider-contact", () => ({
  getProviderContact: { name: "get_provider_contact" },
}));
vi.mock("@/lib/tools/homeowner/offer-provider-email-intro", () => ({
  offerProviderEmailIntro: { name: "offer_provider_email_intro" },
}));
vi.mock("@/lib/tools/homeowner/get-provider-email", () => ({
  getProviderEmail: { name: "get_provider_email" },
}));
vi.mock("@/lib/tools/homeowner/respond-to-quote", () => ({
  respondToQuoteTool: { name: "respond_to_quote" },
}));
vi.mock("@/lib/tools/homeowner/lookup-my-bookings", () => ({
  lookupMyBookings: { name: "lookup_my_bookings" },
}));
vi.mock("@/lib/tools/provider/reschedule-calendar-invite", () => ({
  rescheduleCalendarInvite: { name: "reschedule_calendar_invite" },
}));

// Mock all provider tools.
vi.mock("@/lib/tools/provider/get-today-schedule", () => ({
  getTodaySchedule: { name: "get_today_schedule" },
}));
vi.mock("@/lib/tools/provider/get-upcoming-bookings", () => ({
  getUpcomingBookings: { name: "get_upcoming_bookings" },
}));
vi.mock("@/lib/tools/provider/lookup-customer", () => ({
  lookupCustomer: { name: "lookup_customer" },
}));
vi.mock("@/lib/tools/provider/list-recent-quotes", () => ({
  listRecentQuotes: { name: "list_recent_quotes" },
}));
vi.mock("@/lib/tools/provider/list-recent-invoices", () => ({
  listRecentInvoices: { name: "list_recent_invoices" },
}));
vi.mock("@/lib/tools/provider/get-service-menu", () => ({
  getServiceMenu: { name: "get_service_menu" },
}));
vi.mock("@/lib/tools/provider/get-business-snapshot", () => ({
  getBusinessSnapshot: { name: "get_business_snapshot" },
}));
vi.mock("@/lib/tools/provider/get-profit-breakdown", () => ({
  getProfitBreakdown: { name: "get_profit_breakdown" },
}));
vi.mock("@/lib/tools/provider/get-revenue-by-customer", () => ({
  getRevenueByCustomerTool: { name: "get_revenue_by_customer" },
}));
vi.mock("@/lib/tools/provider/get-storefront-views", () => ({
  getStorefrontViews: { name: "get_storefront_views" },
}));
vi.mock("@/lib/tools/provider/link-check", () => ({
  getLinkCheck: { name: "get_link_check" },
  sendClaimLink: { name: "send_claim_link" },
  textFounderTool: { name: "text_founder" },
}));
vi.mock("@/lib/tools/provider/get-growth-check", () => ({
  getGrowthCheck: { name: "get_growth_check" },
}));
vi.mock("@/lib/tools/provider/send-booking-page-kit", () => ({
  sendBookingPageKitTool: { name: "send_booking_page_kit" },
}));
vi.mock("@/lib/tools/provider/get-crew-payouts", () => ({
  getCrewCosts: { name: "get_crew_costs" },
}));
vi.mock("@/lib/tools/provider/get-crew-payroll", () => ({
  getCrewPayroll: { name: "get_crew_payroll", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/get-crew-schedule", () => ({
  getCrewSchedule: { name: "get_crew_schedule", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/mark-crew-paid", () => ({
  markCrewPaid: { name: "mark_crew_paid", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/assign-crew-to-job", () => ({
  assignCrewToJob: { name: "assign_crew_to_job", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/get-crew-roster", () => ({
  getCrewRoster: { name: "get_crew_roster" },
}));
vi.mock("@/lib/tools/provider/record-provider-fact", () => ({
  recordProviderFact: { name: "record_provider_fact" },
}));
vi.mock("@/lib/tools/provider/get-inbox-briefing", () => ({
  getInboxBriefingTool: { name: "get_inbox_briefing" },
}));
vi.mock("@/lib/tools/provider/list-needs-you", () => ({
  listNeedsYou: { name: "list_needs_you" },
}));
vi.mock("@/lib/tools/provider/list-unread-customer-threads", () => ({
  listUnreadCustomerThreadsTool: { name: "list_unread_customer_threads" },
}));
vi.mock("@/lib/tools/provider/todo/get-todo-list", () => ({
  getTodoList: { name: "get_todo_list" },
}));
vi.mock("@/lib/tools/provider/todo/focus-todo-item", () => ({
  focusTodoItem: { name: "focus_todo_item" },
}));
vi.mock("@/lib/tools/provider/todo/update-todo-item", () => ({
  updateTodoItem: { name: "update_todo_item" },
}));
vi.mock("@/lib/tools/provider/create-quote", () => ({
  createQuote: { name: "create_quote" },
}));
vi.mock("@/lib/tools/provider/create-invoice", () => ({
  createInvoice: { name: "create_invoice" },
}));
vi.mock("@/lib/tools/provider/send-quote", () => ({
  sendQuote: { name: "send_quote" },
}));
vi.mock("@/lib/tools/provider/send-invoice", () => ({
  sendInvoice: { name: "send_invoice" },
}));
vi.mock("@/lib/tools/provider/record-payment", () => ({
  recordPayment: { name: "record_payment" },
}));
vi.mock("@/lib/tools/provider/draft-quote", () => ({
  draftQuote: { name: "draft_quote" },
}));
vi.mock("@/lib/tools/provider/draft-invoice", () => ({
  draftInvoice: { name: "draft_invoice" },
}));
vi.mock("@/lib/tools/provider/set-quote-scheduling", () => ({
  setQuoteScheduling: { name: "set_quote_scheduling" },
}));
vi.mock("@/lib/tools/provider/mark-job-status", () => ({
  markJobStatus: { name: "mark_job_status" },
}));
vi.mock("@/lib/tools/crew/report-job-execution", () => ({
  reportJobExecution: { name: "report_job_execution" },
}));
vi.mock("@/lib/tools/provider/update-availability", () => ({
  updateAvailability: { name: "update_availability" },
}));
vi.mock("@/lib/tools/provider/set-time-off", () => ({
  setTimeOff: { name: "set_time_off" },
}));
vi.mock("@/lib/tools/provider/get-availability", () => ({
  getAvailability: { name: "get_availability" },
}));
vi.mock("@/lib/tools/provider/get-todo-list", () => ({
  getTodoList: { name: "get_todo_list" },
}));
vi.mock("@/lib/tools/provider/advance-todo", () => ({
  advanceTodo: { name: "advance_todo" },
}));
vi.mock("@/lib/tools/provider/record-client-note", () => ({
  recordClientNote: { name: "record_client_note" },
}));
vi.mock("@/lib/tools/provider/add-job-expense", () => ({
  addJobExpense: { name: "add_job_expense" },
}));
vi.mock("@/lib/tools/provider/allocate-expense-across-jobs", () => ({
  allocateExpenseAcrossJobs: { name: "allocate_expense_across_jobs" },
}));
vi.mock("@/lib/tools/provider/get-expense-summary", () => ({
  getExpenseSummary: { name: "get_expense_summary" },
}));
vi.mock("@/lib/tools/provider/extract-quote-line-items", () => ({
  extractQuoteLineItems: { name: "extract_quote_line_items" },
}));
vi.mock("@/lib/tools/provider/import-customer-spreadsheet", () => ({
  importCustomerSpreadsheet: { name: "import_customer_spreadsheet" },
}));
vi.mock("@/lib/tools/provider/undo-import", () => ({
  undoImport: { name: "undo_import" },
}));
vi.mock("@/lib/tools/provider/update-customer-contact", () => ({
  updateCustomerContact: { name: "update_customer_contact" },
}));

// Tools.
vi.mock("@/lib/tools/provider/update-email-settings", () => ({
  updateEmailSettings: { name: "update_email_settings" },
}));
vi.mock("@/lib/tools/provider/send-calendar-invite", () => ({
  sendCalendarInvite: { name: "send_calendar_invite" },
}));
vi.mock("@/lib/tools/provider/reschedule-calendar-invite", () => ({
  rescheduleCalendarInvite: { name: "reschedule_calendar_invite" },
}));
vi.mock("@/lib/tools/provider/cancel-calendar-invite", () => ({
  cancelCalendarInvite: { name: "cancel_calendar_invite" },
}));
vi.mock("@/lib/tools/provider/lock-standing-plan", () => ({
  lockStandingPlan: { name: "lock_standing_plan" },
}));
vi.mock("@/lib/tools/provider/move-booked-job", () => ({
  moveBookedJob: { name: "move_booked_job" },
}));
vi.mock("@/lib/tools/provider/update-job-price", () => ({
  updateJobPrice: { name: "update_job_price" },
}));
vi.mock("@/lib/tools/provider/draft-seasonal-outreach", () => ({
  draftSeasonalOutreach: { name: "draft_seasonal_outreach" },
}));
vi.mock("@/lib/tools/provider/approve-outreach", () => ({
  approveOutreach: { name: "approve_outreach" },
}));
vi.mock("@/lib/tools/homeowner/answer-plan-renewal", () => ({
  answerPlanRenewal: { name: "answer_plan_renewal" },
}));
vi.mock("@/lib/tools/homeowner/answer-plan-offer", () => ({
  answerPlanOffer: { name: "answer_plan_offer" },
}));
vi.mock("@/lib/tools/provider/renewals/plan-renewals", () => ({
  planRenewals: { name: "plan_renewals" },
}));
vi.mock("@/lib/tools/provider/renewals/settle-plan-renewal", () => ({
  settlePlanRenewal: { name: "settle_plan_renewal" },
}));
vi.mock("@/lib/tools/homeowner/answer-route-move", () => ({
  answerRouteMove: { name: "answer_route_move" },
}));
vi.mock("@/lib/tools/provider/route/settle-route-request", () => ({
  settleRouteRequest: { name: "settle_route_request" },
}));

// Tools.
vi.mock("@/lib/tools/provider/manage-suppression", () => ({
  manageSuppression: { name: "manage_suppression" },
}));
vi.mock("@/lib/tools/provider/get-email-stats", () => ({
  getEmailStats: { name: "get_email_stats" },
}));
vi.mock("@/lib/tools/provider/send-review-request", () => ({
  sendReviewRequestTool: { name: "send_review_request" },
}));

// Memory tools.
vi.mock("@/lib/tools/provider/relay-to-customer", () => ({
  relayToCustomer: { name: "relay_to_customer" },
}));
vi.mock("@/lib/tools/provider/relay-to-crew", () => ({
  relayToCrew: { name: "relay_to_crew" },
}));
vi.mock("@/lib/tools/provider/recall-customer", () => ({
  recallCustomer: { name: "recall_customer" },
}));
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
vi.mock("@/lib/tools/provider/booking-page/get-booking-page-status", () => ({
  getBookingPageStatus: { name: "get_booking_page_status" },
}));
vi.mock("@/lib/tools/provider/booking-page/update-services", () => ({
  updateServices: { name: "update_services" },
}));
vi.mock("@/lib/tools/provider/booking-page/update-service-area", () => ({
  updateServiceArea: { name: "update_service_area" },
}));
vi.mock("@/lib/tools/provider/booking-page/update-page-text", () => ({
  updatePageText: { name: "update_page_text" },
}));
vi.mock("@/lib/tools/provider/booking-page/set-logo", () => ({
  setLogo: { name: "set_logo" },
}));
vi.mock("@/lib/tools/provider/booking-page/add-job-photos", () => ({
  addJobPhotos: { name: "add_job_photos" },
}));

// Mock parent tools.
vi.mock("@/lib/tools/parent/get-minor-schedule", () => ({
  getMinorSchedule: { name: "get_minor_schedule" },
}));
vi.mock("@/lib/tools/parent/get-minor-next-job", () => ({
  getMinorNextJob: { name: "get_minor_next_job" },
}));
vi.mock("@/lib/tools/parent/get-minor-earnings-summary", () => ({
  getMinorEarningsSummary: { name: "get_minor_earnings_summary" },
}));
vi.mock("@/lib/tools/parent/get-minor-job-history", () => ({
  getMinorJobHistory: { name: "get_minor_job_history" },
}));
vi.mock("@/lib/tools/parent/get-minor-status", () => ({
  getMinorStatus: { name: "get_minor_status" },
}));

import { composeTools } from "@/lib/tools/compose";

describe("composeTools", () => {
  it("homeowner_dm returns twenty-one homeowner tools (scheduling, instant quote time, menu, scope change, contact, quote response, booking lookup)", () => {
    const tools = composeTools("homeowner_dm", null, "homeowner");
    expect(tools).toHaveLength(21);
    const names = tools.map((t) => t.name);
    expect(names).toContain("web_research");
    expect(names).toContain("find_local_pros");
    expect(names).toContain("record_task_fact");
    expect(names).toContain("record_identity");
    expect(names).toContain("request_callback");
    expect(names).toContain("request_scope_change");
    expect(names).toContain("get_reviews_digest");
    expect(names).toContain("check_scheduling_availability");
    expect(names).toContain("hold_calendar_slot");
    expect(names).toContain("request_quoted_time");
    expect(names).toContain("get_provider_service_menu");
    expect(names).toContain("get_provider_contact");
    expect(names).toContain("offer_provider_email_intro");
    expect(names).toContain("get_provider_email");
    expect(names).toContain("respond_to_quote");
    expect(names).toContain("reschedule_calendar_invite");
    expect(names).toContain("photo_triage");
    expect(names).toContain("lookup_my_bookings");
    expect(names).toContain("answer_route_move");
    expect(names).toContain("answer_plan_offer");
  });

  it("provider_dm + role=provider returns every provider tool when ungated (no plan-gated autopay)", () => {
    const tools = composeTools("provider_dm", null, "provider");
    expect(tools).toHaveLength(95);
    const names = tools.map((t) => t.name);
    // Photo triage: shared with homeowner, used to scope customer-sent photos
    expect(names).toContain("photo_triage");
    // Owner joins one customer's chat (first reply move-to-group trigger)
    expect(names).toContain("add_me_to_customer_chat");
    // Read tools
    expect(names).toContain("get_today_schedule");
    expect(names).toContain("get_upcoming_bookings");
    expect(names).toContain("lookup_customer");
    expect(names).toContain("get_customer_summary");
    expect(names).toContain("get_job_detail");
    expect(names).toContain("update_job_price");
    expect(names).toContain("list_recent_quotes");
    expect(names).toContain("list_recent_invoices");
    expect(names).toContain("get_service_menu");
    expect(names).toContain("get_business_snapshot");
    expect(names).toContain("get_profit_breakdown");
    expect(names).toContain("get_revenue_by_customer");
    expect(names).toContain("get_storefront_views");
    expect(names).toContain("get_crew_costs");
    expect(names).not.toContain("get_crew_payouts");
    expect(names).toContain("get_crew_payroll");
    expect(names).toContain("get_crew_roster");
    expect(names).toContain("record_provider_fact");
    expect(names).toContain("get_inbox_briefing");
    expect(names).toContain("list_needs_you");
    expect(names).toContain("list_unread_customer_threads");
    expect(names).toContain("get_availability");
    expect(names).toContain("get_todo_list");
    expect(names).toContain("focus_todo_item");
    expect(names).toContain("update_todo_item");
    // Write tools
    expect(names).toContain("draft_quote");
    expect(names).toContain("draft_invoice");
    expect(names).not.toContain("create_quote");
    expect(names).not.toContain("create_invoice");
    expect(names).toContain("send_quote");
    expect(names).toContain("send_invoice");
    expect(names).toContain("record_payment");
    expect(names).toContain("update_customer_contact");
    expect(names).toContain("set_quote_scheduling");
    expect(names).toContain("mark_job_status");
    expect(names).toContain("update_availability");
    expect(names).toContain("record_client_note");
    expect(names).toContain("add_job_expense");
    expect(names).toContain("allocate_expense_across_jobs");
    // Comms (PDF/quotes/expenses)
    expect(names).toContain("get_expense_summary");
    expect(names).toContain("extract_quote_line_items");
    // Comms (customer spreadsheet import)
    expect(names).toContain("import_customer_spreadsheet");
    expect(names).toContain("undo_import");
    // Memory tools
    expect(names).toContain("relay_to_customer");
    expect(names).toContain("relay_to_crew");
    expect(names).toContain("recall_customer");
    expect(names).toContain("share_email_thread_with_provider");
    expect(names).toContain("lock_standing_plan");
    expect(names).toContain("move_booked_job");
    expect(names).toContain("get_messaging_policy");
    expect(names).toContain("explain_suppression");
    expect(names).toContain("propose_settings_change");
    // Crew parity with the Claude connector
    expect(names).toContain("get_crew_schedule");
    expect(names).toContain("mark_crew_paid");
    expect(names).toContain("assign_crew_to_job");
    // Booking page setup over text
    expect(names).toContain("get_booking_page_status");
    expect(names).toContain("update_services");
    expect(names).toContain("update_service_area");
    expect(names).toContain("update_page_text");
    expect(names).toContain("set_logo");
    // One-off days off and vacations
    expect(names).toContain("set_time_off");
    expect(names).toContain("add_job_photos");
  });

  it("only the owner's DM gets booking page and billing link tools, never crew, customers, homeowners, or parents", () => {
    const bookingPageTools = [
      "get_billing_link",
      "get_booking_page_status",
      "update_services",
      "update_service_area",
      "update_page_text",
      "set_logo",
      "set_time_off",
      "add_job_photos",
    ];
    const others: Array<
      [Parameters<typeof composeTools>[0], Parameters<typeof composeTools>[2]]
    > = [
      ["provider_dm", "crew"],
      ["provider_dm", "homeowner"],
      ["provider_dm", "parent"],
      ["crew_dm", "crew"],
      ["team_group", "crew"],
      ["team_group", "provider"],
      ["customer_group", "homeowner"],
      ["customer_group", "provider"],
      ["homeowner_dm", "homeowner"],
      ["parent_dm", "parent"],
    ];
    for (const [mode, role] of others) {
      const names = composeTools(mode, null, role).map((t) => t.name);
      for (const tool of bookingPageTools) {
        expect(names, `${mode}/${role}`).not.toContain(tool);
      }
    }
  });

  it("composes crew pay and crew changes only for the owner's own DM", () => {
    const ownerOnly = [
      "get_crew_payroll",
      "get_crew_schedule",
      "mark_crew_paid",
      "assign_crew_to_job",
    ];
    const surfaces: Array<
      [Parameters<typeof composeTools>[0], Parameters<typeof composeTools>[2]]
    > = [
      ["crew_dm", "crew"],
      ["team_group", "crew"],
      ["team_group", "provider"],
      ["customer_group", "homeowner"],
      ["customer_group", "provider"],
      ["homeowner_dm", "homeowner"],
      ["parent_dm", "parent"],
      ["provider_dm", "crew"],
      ["provider_dm", "homeowner"],
    ];
    for (const [mode, role] of surfaces) {
      const names = composeTools(mode, null, role).map((t) => t.name);
      for (const tool of ownerOnly) {
        expect(names, `${mode}/${role} must not get ${tool}`).not.toContain(
          tool,
        );
      }
    }
  });

  it("provider_dm filters crew writes when crew_changes is disabled but keeps crew reads", async () => {
    const { buildProviderToolPrefs } =
      await import("@/lib/settings/tool-policy");
    const prefs = buildProviderToolPrefs({ disabled: ["crew_changes"] }, {});
    const names = composeTools("provider_dm", prefs, "provider").map(
      (t) => t.name,
    );
    expect(names).not.toContain("mark_crew_paid");
    expect(names).not.toContain("assign_crew_to_job");
    expect(names).toContain("get_crew_payroll");
    expect(names).toContain("get_crew_schedule");
  });

  it("provider_dm drops booking page writes when the capability is off, keeping the status read", async () => {
    const { buildProviderToolPrefs } =
      await import("@/lib/settings/tool-policy");
    const prefs = buildProviderToolPrefs({ disabled: ["booking_page"] }, {});
    const names = composeTools("provider_dm", prefs, "provider").map(
      (t) => t.name,
    );
    expect(names).toContain("get_booking_page_status");
    expect(names).not.toContain("update_services");
    expect(names).not.toContain("set_logo");
    expect(names).not.toContain("add_job_photos");
  });

  it("growth tools go to the owner only, and stay on when every capability is off", async () => {
    const growth = [
      "get_growth_check",
      "send_booking_page_kit",
      "get_link_check",
      "send_claim_link",
      "text_founder",
    ];
    const owner = composeTools("provider_dm", null, "provider").map(
      (t) => t.name,
    );
    for (const name of growth) expect(owner).toContain(name);

    const others: Array<
      [Parameters<typeof composeTools>[0], Parameters<typeof composeTools>[2]]
    > = [
      ["provider_dm", "crew"],
      ["provider_dm", "homeowner"],
      ["provider_dm", "parent"],
      ["crew_dm", "crew"],
      ["team_group", "crew"],
      ["team_group", "provider"],
      ["customer_group", "homeowner"],
      ["customer_group", "provider"],
      ["parent_dm", "parent"],
      ["homeowner_dm", "homeowner"],
    ];
    for (const [mode, role] of others) {
      const names = composeTools(mode, null, role).map((t) => t.name);
      for (const name of growth)
        expect(names, `${mode}/${role}`).not.toContain(name);
    }

    const { buildProviderToolPrefs } =
      await import("@/lib/settings/tool-policy");
    const { ALL_AGENT_CAPABILITY_IDS } =
      await import("@/lib/settings/capabilities");
    const allOff = buildProviderToolPrefs(
      { disabled: ALL_AGENT_CAPABILITY_IDS },
      {},
    );
    const gated = composeTools("provider_dm", allOff, "provider").map(
      (t) => t.name,
    );
    for (const name of growth) expect(gated).toContain(name);
  });

  it("provider_dm filters gated tools when prefs disable quotes", async () => {
    const { buildProviderToolPrefs } =
      await import("@/lib/settings/tool-policy");
    const prefs = buildProviderToolPrefs({ disabled: ["quotes"] }, {});
    const tools = composeTools("provider_dm", prefs, "provider");
    const names = tools.map((t) => t.name);
    expect(names).not.toContain("draft_quote");
    expect(names).not.toContain("create_quote");
    expect(names).not.toContain("send_quote");
    expect(names).not.toContain("set_quote_scheduling");
    expect(names).toContain("lookup_customer");
    expect(names).toContain("update_email_settings");
  });

  it("provider_dm filters lock_standing_plan and move_booked_job when calendar_invites is disabled", async () => {
    const { buildProviderToolPrefs } =
      await import("@/lib/settings/tool-policy");
    const prefs = buildProviderToolPrefs(
      { disabled: ["calendar_invites"] },
      {},
    );
    const tools = composeTools("provider_dm", prefs, "provider");
    const names = tools.map((t) => t.name);
    expect(names).not.toContain("lock_standing_plan");
    expect(names).not.toContain("move_booked_job");
    expect(names).not.toContain("send_calendar_invite");
    expect(names).not.toContain("reschedule_calendar_invite");
    expect(names).not.toContain("cancel_calendar_invite");
    expect(names).toContain("get_today_schedule");
  });

  it("provider_dm keeps get_messaging_policy when settings writes are disabled", async () => {
    const { buildProviderToolPrefs } =
      await import("@/lib/settings/tool-policy");
    const prefs = buildProviderToolPrefs(
      { disabled: ["settings_changes"] },
      {},
    );
    const tools = composeTools("provider_dm", prefs, "provider");
    const names = tools.map((t) => t.name);
    expect(names).not.toContain("propose_settings_change");
    expect(names).toContain("get_messaging_policy");
    expect(names).toContain("explain_suppression");
  });

  it("provider_dm keeps get_availability when availability updates are disabled", async () => {
    const { buildProviderToolPrefs } =
      await import("@/lib/settings/tool-policy");
    const prefs = buildProviderToolPrefs({ disabled: ["availability"] }, {});
    const tools = composeTools("provider_dm", prefs, "provider");
    const names = tools.map((t) => t.name);
    expect(names).not.toContain("update_availability");
    expect(names).toContain("get_availability");
  });

  it("provider_dm filters relay_to_crew when customer_messaging is disabled", async () => {
    const { buildProviderToolPrefs } =
      await import("@/lib/settings/tool-policy");
    const prefs = buildProviderToolPrefs(
      { disabled: ["customer_messaging"] },
      {},
    );
    const tools = composeTools("provider_dm", prefs, "provider");
    const names = tools.map((t) => t.name);
    expect(names).not.toContain("relay_to_customer");
    expect(names).not.toContain("relay_to_crew");
    expect(names).not.toContain("recall_customer");
    expect(names).toContain("get_crew_roster");
  });

  it("provider_dm + role=homeowner returns empty (defense-in-depth)", () => {
    const tools = composeTools("provider_dm", null, "homeowner");
    expect(tools).toHaveLength(0);
  });

  it("crew_dm returns schedule reads plus mark_job_status", () => {
    const tools = composeTools("crew_dm", null, "crew");
    // crew_dm must be operational (non-empty tool set).
    expect(tools.length).toBeGreaterThan(0);
    expect(tools).toHaveLength(5);
    const names = tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "get_today_schedule",
        "get_route",
        "get_upcoming_bookings",
        "mark_job_status",
        "report_job_execution",
      ]),
    );
    // Provider-only write tools must NOT be included.
    expect(names).not.toContain("create_quote");
    expect(names).not.toContain("create_invoice");
    expect(names).not.toContain("get_crew_roster");
    expect(names).not.toContain("lookup_customer");
    expect(names).not.toContain("relay_to_customer");
    expect(names).not.toContain("relay_to_crew");
    // Revenue / margin tools must never be composed for crew.
    expect(names).not.toContain("get_profit_breakdown");
    expect(names).not.toContain("get_crew_costs");
    expect(names).not.toContain("get_crew_payouts");
    expect(names).not.toContain("get_revenue_by_customer");
  });

  it("team_group never composes revenue/margin tools", () => {
    const names = composeTools("team_group", null, "crew").map((t) => t.name);
    expect(names).toContain("get_today_schedule");
    expect(names).not.toContain("get_profit_breakdown");
    expect(names).not.toContain("get_crew_costs");
    expect(names).not.toContain("get_crew_payroll");
    expect(names).not.toContain("list_recent_invoices");
  });

  it("crew_dm tool set stays non-empty even when prefs are null", () => {
    const tools = composeTools("crew_dm", null, "crew");
    expect(tools.map((t) => t.name)).toContain("mark_job_status");
  });

  it("customer_group returns coordination tools plus contact sharing and photo_triage", () => {
    const tools = composeTools("customer_group", null, "homeowner");
    expect(tools).toHaveLength(13);
    const names = tools.map((t) => t.name);
    expect(names).toContain("answer_plan_offer");
    expect(names).toContain("request_quoted_time");
    expect(names).toContain("lookup_my_bookings");
    expect(names).not.toContain("get_today_schedule");
    expect(names).not.toContain("get_upcoming_bookings");
    expect(names).toContain("get_provider_contact");
    expect(names).toContain("check_scheduling_availability");
    expect(names).toContain("reschedule_calendar_invite");
    expect(names).toContain("request_callback");
    expect(names).toContain("request_scope_change");
    expect(names).toContain("respond_to_quote");
    expect(names).toContain("get_provider_service_menu");
    // Photo triage parity with homeowner_dm.
    expect(names).toContain("photo_triage");
    // Holds stay DM-only: provider confirms in the group instead.
    expect(names).not.toContain("hold_calendar_slot");
    // Email-intro/direct-email stay DM-only (provider is present in the group).
    expect(names).not.toContain("offer_provider_email_intro");
    expect(names).not.toContain("get_provider_email");
    // Write tools must NOT be included.
    expect(names).not.toContain("create_quote");
    expect(names).not.toContain("create_invoice");
    expect(names).not.toContain("mark_job_status");
    // Memory tools must NOT be included.
    expect(names).not.toContain("relay_to_customer");
    expect(names).not.toContain("relay_to_crew");
    expect(names).not.toContain("recall_customer");
  });

  it("customer_group role=provider includes draft_quote and send_quote", () => {
    const tools = composeTools("customer_group", null, "provider");
    const names = tools.map((t) => t.name);
    expect(names).toContain("draft_quote");
    expect(names).toContain("send_quote");
    expect(names).not.toContain("get_today_schedule");
    expect(names).not.toContain("get_upcoming_bookings");
    expect(names).toContain("check_scheduling_availability");
    expect(names).toContain("request_callback");
  });

  // Without a create path, reschedule answers "use send_calendar_invite" for a
  // tool that is not in the room and the agent can only ask the provider again.
  it("customer_group role=provider can create a booking, not just move one", () => {
    const names = composeTools("customer_group", null, "provider").map(
      (t) => t.name,
    );
    expect(names).toContain("send_calendar_invite");
    expect(names).toContain("reschedule_calendar_invite");
    // Holds stay out: the provider is present and decides in-thread.
    expect(names).not.toContain("hold_calendar_slot");
  });

  it("customer_group role=homeowner does not include draft_quote or send_quote", () => {
    const names = composeTools("customer_group", null, "homeowner").map(
      (t) => t.name,
    );
    expect(names).not.toContain("draft_quote");
    expect(names).not.toContain("send_quote");
    expect(names).not.toContain("get_today_schedule");
    expect(names).not.toContain("get_upcoming_bookings");
  });

  it("customer_group role=homeowner cannot create a booking", () => {
    const names = composeTools("customer_group", null, "homeowner").map(
      (t) => t.name,
    );
    expect(names).not.toContain("send_calendar_invite");
    expect(names).not.toContain("hold_calendar_slot");
  });

  it("team_group returns six tools including mark_job_status and report_job_execution", () => {
    const tools = composeTools("team_group", null, "crew");
    expect(tools).toHaveLength(6);
    const names = tools.map((t) => t.name);
    expect(names).toContain("get_today_schedule");
    expect(names).toContain("get_route");
    expect(names).toContain("get_upcoming_bookings");
    expect(names).toContain("get_crew_roster");
    expect(names).toContain("mark_job_status");
    expect(names).toContain("report_job_execution");
    // Write-only provider tools must NOT be included.
    expect(names).not.toContain("create_quote");
    expect(names).not.toContain("create_invoice");
    expect(names).not.toContain("list_recent_invoices");
    // Memory tools must NOT be included.
    expect(names).not.toContain("relay_to_customer");
    expect(names).not.toContain("relay_to_crew");
    expect(names).not.toContain("recall_customer");
  });

  it("customer_group does not expose create_quote even with role=homeowner (defense-in-depth)", () => {
    const tools = composeTools("customer_group", null, "homeowner");
    expect(tools.map((t) => t.name)).not.toContain("create_quote");
  });

  it("parent_dm returns five read-only tools", () => {
    const tools = composeTools("parent_dm", null, "parent");
    expect(tools).toHaveLength(5);
    const names = tools.map((t) => t.name);
    expect(names).toContain("get_minor_schedule");
    expect(names).toContain("get_minor_next_job");
    expect(names).toContain("get_minor_earnings_summary");
    expect(names).toContain("get_minor_job_history");
    expect(names).toContain("get_minor_status");
  });

  it("parent_dm does not expose any write tools", () => {
    const tools = composeTools("parent_dm", null, "parent");
    const names = tools.map((t) => t.name);
    const forbidden = [
      "create_quote",
      "create_invoice",
      "mark_job_status",
      "update_availability",
      "record_client_note",
      "add_job_expense",
      "set_quote_scheduling",
      "relay_to_customer",
      "relay_to_crew",
      "recall_customer",
    ];
    for (const name of forbidden) {
      expect(names).not.toContain(name);
    }
  });

  it("provider tools do not overlap with homeowner tools (except shared calendar/photo tools)", () => {
    // photo_triage is deliberately shared: homeowners triage their own photos,
    // providers triage customer-sent photos while scoping a quote.
    const shared = new Set(["reschedule_calendar_invite", "photo_triage"]);
    const homeownerNames = new Set(
      composeTools("homeowner_dm", null, "homeowner").map((t) => t.name),
    );
    for (const t of composeTools("provider_dm", null, "provider")) {
      if (shared.has(t.name)) continue;
      expect(homeownerNames.has(t.name)).toBe(false);
    }
  });
});
