// Tests for runParentAgent.

import { describe, it, expect, vi, beforeEach } from "vitest";

const mockCallClaude = vi.hoisted(() => vi.fn());
const mockGetMinorProviderSnapshot = vi.hoisted(() => vi.fn());

vi.mock("@/lib/claude", () => ({
  callClaude: mockCallClaude,
  CLAUDE_MAIN_AGENT: "claude-sonnet-4-6",
}));

vi.mock("@/lib/parent/parent-data", () => ({
  getMinorProviderSnapshot: mockGetMinorProviderSnapshot,
}));

// Mock all tools.
vi.mock("@/lib/tools/homeowner/web-research", () => ({ webResearch: { name: "web_research", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/photo-triage", () => ({ photoTriage: { name: "photo_triage", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/find-local-pros", () => ({ findLocalPros: { name: "find_local_pros", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/record-task-fact", () => ({ recordTaskFact: { name: "record_task_fact", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/record-identity", () => ({ recordIdentity: { name: "record_identity", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/request-callback", () => ({ requestCallback: { name: "request_callback", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/get-reviews-digest", () => ({ getReviewsDigest: { name: "get_reviews_digest", handler: vi.fn() } }));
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
vi.mock("@/lib/tools/parent/get-minor-earnings-summary", () => ({ getMinorEarningsSummary: { name: "get_minor_earnings_summary", handler: vi.fn() } }));
vi.mock("@/lib/tools/parent/get-minor-job-history", () => ({ getMinorJobHistory: { name: "get_minor_job_history", handler: vi.fn() } }));
vi.mock("@/lib/tools/parent/get-minor-status", () => ({ getMinorStatus: { name: "get_minor_status", handler: vi.fn() } }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: { findMany: vi.fn().mockResolvedValue([]) },
    conversationContext: { findUnique: vi.fn().mockResolvedValue(null) },
    actor: { findUnique: vi.fn().mockResolvedValue({ firstName: "Pat", lastName: "Guardian" }) },
    providerParentLink: { findFirst: vi.fn().mockResolvedValue({ relationship: "guardian" }) },
    crewMember: { findMany: vi.fn().mockResolvedValue([]) },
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

import { runParentAgent } from "@/agents/parent/run";
import { buildParentSystemPrompt } from "@/agents/parent/system-prompt";
import { composeTools } from "@/lib/tools/compose";

const CTX_WITH_SCOPE = Object.freeze({
  conversationId: "conv-parent-1",
  mode: "parent_dm" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "parent-actor-1",
  role: "parent" as const,
  participants: Object.freeze([]),
  scopedToProviderProfileId: "provider-profile-1",
});

const CTX_NO_SCOPE = Object.freeze({
  ...CTX_WITH_SCOPE,
  scopedToProviderProfileId: null,
});

const SNAPSHOT = {
  providerProfileId: "provider-profile-1",
  businessName: "Jordan's Cleaning Co",
  ownerFirstName: "Jordan",
  ownerLastName: "Lee",
  ownerPhone: "+14045550100",
  zip: "30301",
  city: "Atlanta",
  state: "GA",
  serviceAreaZips: ["30301", "30309"],
  tier: "STARTING",
  ratingAvg: 4.9,
  ratingCount: 18,
  jobsCompleted: 42,
  isAvailable: true,
  acceptsOnlinePayment: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGetMinorProviderSnapshot.mockResolvedValue(SNAPSHOT);
});

describe("runParentAgent", () => {
  it("returns safe fallback when scopedToProviderProfileId is null", async () => {
    const result = await runParentAgent(CTX_NO_SCOPE, "hi");

    expect(result.text).toMatch(/linked provider/i);
    expect(mockCallClaude).not.toHaveBeenCalled();
  });

  it("calls Claude with CLAUDE_MAIN_AGENT when scope is set", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "Jordan has 2 jobs this week.",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 200, outputTokens: 30, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await runParentAgent(CTX_WITH_SCOPE, "what jobs does Jordan have this week?");

    expect(result.text).toContain("Jordan");
    expect(mockCallClaude).toHaveBeenCalledOnce();
    expect(mockCallClaude.mock.calls[0]![0].model).toBe("claude-sonnet-4-6");
  });

  it("system prompt contains guardian-facing identity (not 'provider operations assistant')", () => {
    const prompt = buildParentSystemPrompt(CTX_WITH_SCOPE, { firstName: "Pat", lastName: "Guardian" }, SNAPSHOT, "guardian");
    expect(prompt).not.toMatch(/provider operations assistant/i);
    expect(prompt).toMatch(/parent|guardian/i);
    expect(prompt).toContain("Jordan");
  });

  it("parent_dm tool set contains five read tools", () => {
    const tools = composeTools("parent_dm", null, "parent");
    expect(tools).toHaveLength(5);
    const names = tools.map((t) => t.name);
    expect(names).toContain("get_minor_schedule");
    expect(names).toContain("get_minor_next_job");
    expect(names).toContain("get_minor_earnings_summary");
    expect(names).toContain("get_minor_job_history");
    expect(names).toContain("get_minor_status");
  });

  it("parent_dm tool set contains NO write tools", () => {
    const tools = composeTools("parent_dm", null, "parent");
    const names = tools.map((t) => t.name);
    const forbidden = ["create_quote", "create_invoice", "mark_job_status", "update_availability", "record_client_note", "add_job_expense"];
    for (const name of forbidden) {
      expect(names).not.toContain(name);
    }
  });
});
