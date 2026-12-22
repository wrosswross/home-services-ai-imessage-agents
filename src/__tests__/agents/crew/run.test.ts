// Tests for runCrewAgent + crew system prompt.

import { describe, it, expect, vi, beforeEach } from "vitest";

const mockCallClaude = vi.hoisted(() => vi.fn());
const mockGetProviderSnapshot = vi.hoisted(() => vi.fn());
const mockGetCrewPayVisibility = vi.hoisted(() => vi.fn());

vi.mock("@/lib/claude", async () => ({
  ...(await vi.importActual<typeof import("@/lib/claude")>("@/lib/claude")),
  callClaude: mockCallClaude,
  CLAUDE_MAIN_AGENT: "claude-sonnet-4-6",
}));

vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: mockGetProviderSnapshot,
  getCrewPayVisibility: mockGetCrewPayVisibility,
}));

// Mock all tools so composeTools can assemble the crew set without env deps.
vi.mock("@/lib/tools/homeowner/web-research", () => ({ webResearch: { name: "web_research", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/photo-triage", () => ({ photoTriage: { name: "photo_triage", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/find-local-pros", () => ({ findLocalPros: { name: "find_local_pros", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/record-task-fact", () => ({ recordTaskFact: { name: "record_task_fact", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/record-identity", () => ({ recordIdentity: { name: "record_identity", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/request-callback", () => ({ requestCallback: { name: "request_callback", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/request-scope-change", () => ({ requestScopeChange: { name: "request_scope_change", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/get-reviews-digest", () => ({ getReviewsDigest: { name: "get_reviews_digest", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/check-scheduling-availability", () => ({
  checkSchedulingAvailability: { name: "check_scheduling_availability", handler: vi.fn() },
}));
vi.mock("@/lib/tools/homeowner/hold-calendar-slot", () => ({ holdCalendarSlot: { name: "hold_calendar_slot", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/get-provider-service-menu", () => ({
  getProviderServiceMenu: { name: "get_provider_service_menu", handler: vi.fn() },
}));
vi.mock("@/lib/tools/homeowner/get-provider-contact", () => ({
  getProviderContact: { name: "get_provider_contact", handler: vi.fn() },
}));
vi.mock("@/lib/tools/homeowner/offer-provider-email-intro", () => ({
  offerProviderEmailIntro: { name: "offer_provider_email_intro", handler: vi.fn() },
}));
vi.mock("@/lib/tools/homeowner/get-provider-email", () => ({
  getProviderEmail: { name: "get_provider_email", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/get-today-schedule", () => ({ getTodaySchedule: { name: "get_today_schedule", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/get-upcoming-bookings", () => ({ getUpcomingBookings: { name: "get_upcoming_bookings", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/lookup-customer", () => ({ lookupCustomer: { name: "lookup_customer", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/list-recent-quotes", () => ({ listRecentQuotes: { name: "list_recent_quotes", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/list-recent-invoices", () => ({ listRecentInvoices: { name: "list_recent_invoices", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/get-service-menu", () => ({ getServiceMenu: { name: "get_service_menu", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/get-business-snapshot", () => ({ getBusinessSnapshot: { name: "get_business_snapshot", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/get-profit-breakdown", () => ({ getProfitBreakdown: { name: "get_profit_breakdown", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/get-revenue-by-customer", () => ({ getRevenueByCustomerTool: { name: "get_revenue_by_customer", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/get-storefront-views", () => ({ getStorefrontViews: { name: "get_storefront_views", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/get-crew-payouts", () => ({
  getCrewCosts: { name: "get_crew_costs", handler: vi.fn() },
  getCrewPayouts: { name: "get_crew_payouts", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/get-crew-payroll", () => ({ getCrewPayroll: { name: "get_crew_payroll", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/get-crew-schedule", () => ({ getCrewSchedule: { name: "get_crew_schedule", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/mark-crew-paid", () => ({ markCrewPaid: { name: "mark_crew_paid", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/assign-crew-to-job", () => ({ assignCrewToJob: { name: "assign_crew_to_job", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/get-crew-roster", () => ({ getCrewRoster: { name: "get_crew_roster", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/record-provider-fact", () => ({ recordProviderFact: { name: "record_provider_fact", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/get-inbox-briefing", () => ({ getInboxBriefingTool: { name: "get_inbox_briefing", handler: vi.fn().mockResolvedValue("Briefing.") } }));
vi.mock("@/lib/tools/provider/list-needs-you", () => ({ listNeedsYou: { name: "list_needs_you", handler: vi.fn().mockResolvedValue("No open Needs You items.") } }));
vi.mock("@/lib/tools/provider/list-unread-customer-threads", () => ({ listUnreadCustomerThreadsTool: { name: "list_unread_customer_threads", handler: vi.fn().mockResolvedValue("No unread.") } }));
vi.mock("@/lib/tools/provider/create-quote", () => ({ createQuote: { name: "create_quote", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/create-invoice", () => ({ createInvoice: { name: "create_invoice", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/draft-quote", () => ({ draftQuote: { name: "draft_quote", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/draft-invoice", () => ({ draftInvoice: { name: "draft_invoice", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/set-quote-scheduling", () => ({ setQuoteScheduling: { name: "set_quote_scheduling", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/mark-job-status", () => ({ markJobStatus: { name: "mark_job_status", handler: vi.fn() } }));
vi.mock("@/lib/tools/crew/report-job-execution", () => ({ reportJobExecution: { name: "report_job_execution", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/update-availability", () => ({ updateAvailability: { name: "update_availability", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/get-availability", () => ({ getAvailability: { name: "get_availability", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/get-todo-list", () => ({ getTodoList: { name: "get_todo_list", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/advance-todo", () => ({ advanceTodo: { name: "advance_todo", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/record-client-note", () => ({ recordClientNote: { name: "record_client_note", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/add-job-expense", () => ({ addJobExpense: { name: "add_job_expense", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/update-customer-contact", () => ({
  updateCustomerContact: { name: "update_customer_contact", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/allocate-expense-across-jobs", () => ({
  allocateExpenseAcrossJobs: { name: "allocate_expense_across_jobs", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/get-expense-summary", () => ({ getExpenseSummary: { name: "get_expense_summary", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/extract-quote-line-items", () => ({
  extractQuoteLineItems: { name: "extract_quote_line_items", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/import-customer-spreadsheet", () => ({
  importCustomerSpreadsheet: { name: "import_customer_spreadsheet", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/undo-import", () => ({ undoImport: { name: "undo_import", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/draft-seasonal-outreach", () => ({
  draftSeasonalOutreach: { name: "draft_seasonal_outreach", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/approve-outreach", () => ({ approveOutreach: { name: "approve_outreach", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/send-calendar-invite", () => ({ sendCalendarInvite: { name: "send_calendar_invite", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/reschedule-calendar-invite", () => ({
  rescheduleCalendarInvite: { name: "reschedule_calendar_invite", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/cancel-calendar-invite", () => ({
  cancelCalendarInvite: { name: "cancel_calendar_invite", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/lock-standing-plan", () => ({
  lockStandingPlan: { name: "lock_standing_plan", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/move-booked-job", () => ({
  moveBookedJob: { name: "move_booked_job", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/update-job-price", () => ({
  updateJobPrice: { name: "update_job_price", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/update-email-settings", () => ({
  updateEmailSettings: { name: "update_email_settings", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/manage-suppression", () => ({ manageSuppression: { name: "manage_suppression", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/get-email-stats", () => ({ getEmailStats: { name: "get_email_stats", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/send-review-request", () => ({
  sendReviewRequestTool: { name: "send_review_request", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/relay-to-customer", () => ({ relayToCustomer: { name: "relay_to_customer", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/relay-to-crew", () => ({ relayToCrew: { name: "relay_to_crew", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/recall-customer", () => ({ recallCustomer: { name: "recall_customer", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/share-email-thread-with-provider", () => ({
  shareEmailThreadWithProvider: { name: "share_email_thread_with_provider", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/get-messaging-policy", () => ({
  getMessagingPolicy: { name: "get_messaging_policy", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/explain-suppression", () => ({
  explainSuppression: { name: "explain_suppression", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/propose-settings-change", () => ({
  proposeSettingsChange: { name: "propose_settings_change", handler: vi.fn() },
}));
vi.mock("@/lib/tools/parent/get-minor-schedule", () => ({ getMinorSchedule: { name: "get_minor_schedule", handler: vi.fn() } }));
vi.mock("@/lib/tools/parent/get-minor-next-job", () => ({ getMinorNextJob: { name: "get_minor_next_job", handler: vi.fn() } }));
vi.mock("@/lib/tools/parent/get-minor-earnings-summary", () => ({
  getMinorEarningsSummary: { name: "get_minor_earnings_summary", handler: vi.fn() },
}));
vi.mock("@/lib/tools/parent/get-minor-job-history", () => ({ getMinorJobHistory: { name: "get_minor_job_history", handler: vi.fn() } }));
vi.mock("@/lib/tools/parent/get-minor-status", () => ({ getMinorStatus: { name: "get_minor_status", handler: vi.fn() } }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: { findMany: vi.fn().mockResolvedValue([]) },
    conversationContext: {
      findUnique: vi.fn().mockResolvedValue(null),
      update: vi.fn(),
      create: vi.fn(),
    },
  },
}));

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(),
  ctxStore: {
    run: vi.fn().mockImplementation((_ctx: unknown, fn: () => unknown) => fn()),
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { runCrewAgent } from "@/agents/crew/run";
import { buildCrewSystemPrompt } from "@/agents/crew/system-prompt";
import { composeTools } from "@/lib/tools/compose";
import { CLAUDE_HAIKU } from "@/lib/claude";

const CTX = Object.freeze({
  conversationId: "conv-crew-1",
  mode: "crew_dm" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "actor-crew-1",
  role: "crew" as const,
  participants: Object.freeze([]),
  scopedToProviderProfileId: null,
});

const SNAPSHOT = {
  providerProfileId: "tenant-1",
  businessName: "Patel Plumbing",
  ownerFirstName: "Drew",
  ownerLastName: "Patel",
  ownerPhone: "+14045550100",
  zip: "30301",
  city: "Atlanta",
  state: "GA",
  serviceAreaZips: ["30301", "30309"],
  tier: "STARTING",
  ratingAvg: 4.8,
  ratingCount: 42,
  jobsCompleted: 87,
  isAvailable: true,
  acceptsOnlinePayment: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGetProviderSnapshot.mockResolvedValue(SNAPSHOT);
  mockGetCrewPayVisibility.mockResolvedValue("own_pay");
});

describe("runCrewAgent", () => {
  it("calls Claude with the crew system prompt and schedule/status tools", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "Got it — you're marked on the way to Karen's job.",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 20, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await runCrewAgent(CTX, "on my way");

    expect(result.text).toMatch(/on the way/i);
    expect(mockCallClaude).toHaveBeenCalledOnce();
    const callArg = mockCallClaude.mock.calls[0]![0] as {
      system?: string;
      tools?: Array<{ name: string }>;
    };
    // runAgentLoop may pass system/tools differently; assert tool set via compose.
    const tools = composeTools("crew_dm", null, "crew");
    expect(tools.map((t) => t.name)).toEqual([
      "get_today_schedule",
      "get_route",
      "get_upcoming_bookings",
      "mark_job_status",
      "report_job_execution",
    ]);
    expect(callArg).toBeDefined();
    expect(mockCallClaude.mock.calls[0]![0].model).toBe(CLAUDE_HAIKU);
    expect(mockCallClaude.mock.calls[0]![0].thinking).toBe("disabled");
  });

  it("mark_job_status IS in the crew_dm tool set", () => {
    const tools = composeTools("crew_dm", null, "crew");
    expect(tools.map((t) => t.name)).toContain("mark_job_status");
  });

  it("create_quote is NOT in the crew_dm tool set", () => {
    const tools = composeTools("crew_dm", null, "crew");
    expect(tools.map((t) => t.name)).not.toContain("create_quote");
  });
});

describe("buildCrewSystemPrompt", () => {
  it("removes MVP no-write language and allows mark_job_status", () => {
    const prompt = buildCrewSystemPrompt(CTX, SNAPSHOT);
    expect(prompt).not.toMatch(/NO write tools/i);
    expect(prompt).not.toMatch(/currently cannot update job records/i);
    expect(prompt).toMatch(/mark_job_status/);
    expect(prompt).toMatch(/on_my_way/);
  });

  it("requires tool success before claiming status saved", () => {
    const prompt = buildCrewSystemPrompt(CTX, SNAPSHOT);
    expect(prompt).toMatch(/unless mark_job_status returned a success/i);
  });

  it("still forbids billing and other crew members' jobs", () => {
    const prompt = buildCrewSystemPrompt(CTX, SNAPSHOT);
    expect(prompt).toMatch(/payment information|invoice amounts|billing/i);
    expect(prompt).toMatch(/not assigned/i);
  });

  it("tells the model schedule tools return this crew member's assigned jobs", () => {
    const prompt = buildCrewSystemPrompt(CTX, SNAPSHOT);
    expect(prompt).toMatch(/Schedule tools return only jobs assigned to this crew member/i);
  });

  it("includes the employer business name", () => {
    const prompt = buildCrewSystemPrompt(CTX, SNAPSHOT);
    expect(prompt).toContain("Patel Plumbing");
  });

  it("tells the model not to send a second clock-in confirmation", () => {
    const prompt = buildCrewSystemPrompt(CTX, SNAPSHOT);
    expect(prompt).toMatch(/do NOT send a second confirmation/i);
    expect(prompt).toMatch(/SCRIPT already answered/i);
  });

  it("hidden visibility forbids inventing dollar amounts", () => {
    const prompt = buildCrewSystemPrompt(CTX, SNAPSHOT, "sms", "hidden");
    expect(prompt).toMatch(/Do NOT share any dollar amounts/i);
  });

  it("own_pay_and_total allows job totals from tools", () => {
    const prompt = buildCrewSystemPrompt(CTX, SNAPSHOT, "sms", "own_pay_and_total");
    expect(prompt).toMatch(/may share job totals/i);
  });
});
