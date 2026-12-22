// Tests for runTeamGroupAgent.

import { describe, it, expect, vi, beforeEach } from "vitest";

import { stubBlooioClient } from "@/__tests__/helpers/blooio-client-mock";

const mockCallClaude = vi.hoisted(() => vi.fn());
const mockClassifyGroupInbound = vi.hoisted(() => vi.fn());
const mockGetProviderSnapshot = vi.hoisted(() => vi.fn());
const mockGetCrewPayVisibility = vi.hoisted(() => vi.fn());

vi.mock("@/lib/claude", async () => ({
  ...(await vi.importActual<typeof import("@/lib/claude")>("@/lib/claude")),
  callClaude: mockCallClaude,
  CLAUDE_MAIN_AGENT: "claude-sonnet-4-6",
}));

vi.mock("@/lib/group/classifier", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/group/classifier")>();
  return {
    ...actual,
    classifyGroupInbound: mockClassifyGroupInbound,
    detectGroupCommand: vi.fn().mockReturnValue(null),
  };
});

vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: mockGetProviderSnapshot,
  getCrewPayVisibility: mockGetCrewPayVisibility,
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

vi.mock("@/lib/channels/blooio/client", async (importOriginal) =>
  stubBlooioClient(importOriginal, {
    blooioSendReaction: vi.fn().mockResolvedValue(undefined),
  }),
);

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(),
  ctxStore: {
    run: vi.fn().mockImplementation((_ctx: unknown, fn: () => unknown) => fn()),
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { runTeamGroupAgent } from "@/agents/team-group/run";
import { buildTeamGroupSystemPrompt } from "@/agents/team-group/system-prompt";
import { composeTools } from "@/lib/tools/compose";
import { CLAUDE_HAIKU } from "@/lib/claude";

const CTX = Object.freeze({
  conversationId: "conv-team-1",
  mode: "team_group" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "actor-crew-1",
  role: "crew" as const,
  participants: Object.freeze([]),
  scopedToProviderProfileId: null,
});

const GROUP_CTX = {
  senderPhone: "+14045550201",
  participants: [{ identifier: "+14045550201", name: "Carlos" }],
  groupId: "team-group-001",
};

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

describe("runTeamGroupAgent", () => {
  it("allowlist skips social crumbs without calling the agent", async () => {
    const result = await runTeamGroupAgent(CTX, "thanks", GROUP_CTX);

    expect(result.text).toBeNull();
    expect(mockCallClaude).not.toHaveBeenCalled();
    expect(mockClassifyGroupInbound).not.toHaveBeenCalled();
  });

  it("runs the agent for crew questions without a Haiku lobby", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "Next job is at 123 Main St at 2pm.",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 200, outputTokens: 30, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await runTeamGroupAgent(CTX, "village what's the next address?", GROUP_CTX);

    expect(result.text).toContain("Main St");
    expect(mockCallClaude).toHaveBeenCalledOnce();
    expect(mockCallClaude.mock.calls[0]![0].model).toBe(CLAUDE_HAIKU);
    expect(mockCallClaude.mock.calls[0]![0].thinking).toBe("disabled");
  });

  it("mark_job_status IS in the team_group tool set", () => {
    const tools = composeTools("team_group", null, "crew");
    expect(tools.map((t) => t.name)).toContain("mark_job_status");
  });

  it("team_group system prompt does NOT contain 'invoice' or 'payment'", () => {
    const prompt = buildTeamGroupSystemPrompt(CTX, SNAPSHOT, false);
    const lower = prompt.toLowerCase();
    // The static prompt explicitly forbids sharing invoice/payment data with crew.
    expect(lower).not.toMatch(/crew.*can.*see.*invoice/);
    expect(lower).not.toMatch(/crew.*can.*access.*payment/);
  });

  it("team_group system prompt allows sharing customer phone number", () => {
    const prompt = buildTeamGroupSystemPrompt(CTX, SNAPSHOT, false);
    expect(prompt).toMatch(/customer.*phone/i);
  });

  it("tells the model not to send a second clock-in confirmation", () => {
    const prompt = buildTeamGroupSystemPrompt(CTX, SNAPSHOT, false);
    expect(prompt).toMatch(/do NOT send a second confirmation/i);
    expect(prompt).toMatch(/SCRIPT already answered/i);
  });

  it("team_group prompt scopes the full book to the owner and assignments to crew", () => {
    const prompt = buildTeamGroupSystemPrompt(CTX, SNAPSHOT, false);
    expect(prompt).toMatch(/business owner sees the full book/i);
    expect(prompt).toMatch(/crew member sees only jobs assigned to them/i);
    expect(prompt).toMatch(/Do not tell crew they can see other members' unassigned jobs/i);
    expect(prompt).toMatch(/Never ask for a booking ID/i);
    expect(prompt).toMatch(/do not shrink it/i);
    expect(prompt).toMatch(/exactly SILENT/i);
  });

  it("list_recent_invoices is NOT in the team_group tool set", () => {
    const tools = composeTools("team_group", null, "crew");
    expect(tools.map((t) => t.name)).not.toContain("list_recent_invoices");
  });

  it("create_quote is NOT in the team_group tool set", () => {
    const tools = composeTools("team_group", null, "crew");
    expect(tools.map((t) => t.name)).not.toContain("create_quote");
  });

  it.each([
    "running late",
    "late",
    "stuck in traffic",
    "20 mins out",
    "5 min out",
    "be there soon",
    "on my way",
    "otw to karen",
    "heading to elm",
    "done at karens",
  ])(
    "operational bypass skips classifier for %s",
    async (body) => {
      mockCallClaude.mockResolvedValueOnce({
        content: "Got it — thanks for the update.",
        toolUses: [],
        stopReason: "end_turn",
        usage: {
          inputTokens: 100,
          outputTokens: 20,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
        },
      });

      const result = await runTeamGroupAgent(CTX, body, GROUP_CTX);

      expect(mockClassifyGroupInbound).not.toHaveBeenCalled();
      expect(mockCallClaude).toHaveBeenCalledOnce();
      expect(result.text).toContain("Got it");
    },
  );
});
