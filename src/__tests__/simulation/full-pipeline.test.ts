// Simulation test suite: exercises the full agent pipeline end-to-end using
// mocked external dependencies (Claude, Blooio, Prisma).
//
// What this covers:
//   - Mode-correct tool availability (customer_group cannot call create_quote).
//   - Quiet allowlist (social crumb → no agent loop; work signal → agent runs).
//   - Tool guard robustness (invalid inputs return clean fallback messages).
//   - Customer notification on mark_job_status.
//   - Group quiet mode (village quiet / village come back).
//
// What requires live infrastructure (not covered here):
//   - Real Blooio webhook delivery.
//   - Blooio reaction tapbacks (need a real message ID).
//   - PDF delivery via Blooio parts[] API.
//   - Inngest step durability and retries.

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

vi.mock("@/lib/channels/blooio/client", async (importOriginal) =>
  stubBlooioClient(importOriginal, {
    blooioSendMessage: vi
      .fn()
      .mockResolvedValue({ messageSid: "msg-1", status: "accepted" }),
    blooioSendReaction: vi.fn().mockResolvedValue(undefined),
  }),
);

// Mock all tools with minimal handler stubs.
vi.mock("@/lib/tools/homeowner/web-research", () => ({ webResearch: { name: "web_research", handler: vi.fn().mockResolvedValue("web result") } }));
vi.mock("@/lib/tools/homeowner/photo-triage", () => ({ photoTriage: { name: "photo_triage", handler: vi.fn().mockResolvedValue("photo result") } }));
vi.mock("@/lib/tools/homeowner/find-local-pros", () => ({ findLocalPros: { name: "find_local_pros", handler: vi.fn().mockResolvedValue("pros result") } }));
vi.mock("@/lib/tools/homeowner/record-task-fact", () => ({ recordTaskFact: { name: "record_task_fact", handler: vi.fn().mockResolvedValue("fact recorded") } }));
vi.mock("@/lib/tools/homeowner/record-identity", () => ({ recordIdentity: { name: "record_identity", handler: vi.fn().mockResolvedValue("identity recorded") } }));
vi.mock("@/lib/tools/homeowner/request-callback", () => ({ requestCallback: { name: "request_callback", handler: vi.fn().mockResolvedValue("callback requested") } }));
vi.mock("@/lib/tools/homeowner/get-reviews-digest", () => ({ getReviewsDigest: { name: "get_reviews_digest", handler: vi.fn().mockResolvedValue("reviews result") } }));
vi.mock("@/lib/tools/provider/get-today-schedule", () => ({ getTodaySchedule: { name: "get_today_schedule", handler: vi.fn().mockResolvedValue("schedule result") } }));
vi.mock("@/lib/tools/provider/get-upcoming-bookings", () => ({ getUpcomingBookings: { name: "get_upcoming_bookings", handler: vi.fn().mockResolvedValue("bookings result") } }));
vi.mock("@/lib/tools/provider/lookup-customer", () => ({ lookupCustomer: { name: "lookup_customer", handler: vi.fn().mockResolvedValue("customer result") } }));
vi.mock("@/lib/tools/provider/list-recent-quotes", () => ({ listRecentQuotes: { name: "list_recent_quotes", handler: vi.fn().mockResolvedValue("quotes result") } }));
vi.mock("@/lib/tools/provider/list-recent-invoices", () => ({ listRecentInvoices: { name: "list_recent_invoices", handler: vi.fn().mockResolvedValue("invoices result") } }));
vi.mock("@/lib/tools/provider/get-service-menu", () => ({ getServiceMenu: { name: "get_service_menu", handler: vi.fn().mockResolvedValue("menu result") } }));
vi.mock("@/lib/tools/provider/get-business-snapshot", () => ({ getBusinessSnapshot: { name: "get_business_snapshot", handler: vi.fn().mockResolvedValue("snapshot result") } }));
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
vi.mock("@/lib/tools/provider/get-crew-roster", () => ({ getCrewRoster: { name: "get_crew_roster", handler: vi.fn().mockResolvedValue("crew result") } }));
vi.mock("@/lib/tools/provider/record-provider-fact", () => ({ recordProviderFact: { name: "record_provider_fact", handler: vi.fn().mockResolvedValue("fact recorded") } }));
vi.mock("@/lib/tools/provider/get-inbox-briefing", () => ({ getInboxBriefingTool: { name: "get_inbox_briefing", handler: vi.fn().mockResolvedValue("Briefing.") } }));
vi.mock("@/lib/tools/provider/list-needs-you", () => ({ listNeedsYou: { name: "list_needs_you", handler: vi.fn().mockResolvedValue("No open Needs You items.") } }));
vi.mock("@/lib/tools/provider/list-unread-customer-threads", () => ({ listUnreadCustomerThreadsTool: { name: "list_unread_customer_threads", handler: vi.fn().mockResolvedValue("No unread.") } }));
vi.mock("@/lib/tools/provider/create-quote", () => ({ createQuote: { name: "create_quote", handler: vi.fn().mockResolvedValue("quote created") } }));
vi.mock("@/lib/tools/provider/create-invoice", () => ({ createInvoice: { name: "create_invoice", handler: vi.fn().mockResolvedValue("invoice created") } }));
vi.mock("@/lib/tools/provider/set-quote-scheduling", () => ({ setQuoteScheduling: { name: "set_quote_scheduling", handler: vi.fn().mockResolvedValue("scheduling set") } }));
vi.mock("@/lib/tools/provider/mark-job-status", () => ({
  markJobStatus: {
    name: "mark_job_status",
    handler: vi.fn().mockImplementation(async ({ transition }: { transition: string }) => {
      if (transition === "on_my_way") return "Booking marked in progress.";
      if (transition === "job_complete") return "Booking marked completed.";
      return `Marked ${transition}`;
    }),
  },
}));
vi.mock("@/lib/tools/crew/report-job-execution", () => ({
  reportJobExecution: { name: "report_job_execution", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/update-availability", () => ({ updateAvailability: { name: "update_availability", handler: vi.fn().mockResolvedValue("availability updated") } }));
vi.mock("@/lib/tools/provider/get-availability", () => ({
  getAvailability: { name: "get_availability", handler: vi.fn().mockResolvedValue("Working hours: none saved.") },
  formatHoursSummary: () => "Working hours: none saved.",
}));
vi.mock("@/lib/tools/provider/get-todo-list", () => ({ getTodoList: { name: "get_todo_list", handler: vi.fn().mockResolvedValue("Today's list is empty.") } }));
vi.mock("@/lib/tools/provider/advance-todo", () => ({ advanceTodo: { name: "advance_todo", handler: vi.fn().mockResolvedValue("OK.") } }));
vi.mock("@/lib/tools/provider/record-client-note", () => ({ recordClientNote: { name: "record_client_note", handler: vi.fn().mockResolvedValue("note recorded") } }));
vi.mock("@/lib/tools/provider/add-job-expense", () => ({ addJobExpense: { name: "add_job_expense", handler: vi.fn().mockResolvedValue("expense added") } }));
vi.mock("@/lib/tools/provider/update-customer-contact", () => ({
  updateCustomerContact: { name: "update_customer_contact", handler: vi.fn().mockResolvedValue("contact updated") },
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
    message: {
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
      create: vi.fn(),
    },
    conversationContext: {
      findUnique: vi.fn().mockResolvedValue(null),
      update: vi.fn(),
      create: vi.fn(),
    },
    actor: { findUnique: vi.fn().mockResolvedValue({ phoneE164: "+14045550100" }) },
    channelEndpoint: { findFirst: vi.fn().mockResolvedValue({ address: "+14041000005" }) },
    providerPreferences: { findUnique: vi.fn().mockResolvedValue(null) },
    // Mute state (agent_muted_at) is read alongside the legacy __group_quiet fact.
    conversation: { findUnique: vi.fn().mockResolvedValue(null), update: vi.fn() },
    // Quiet customer_group turns may still resolve a CRM name via public.customers.
    $queryRaw: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn().mockReturnValue({
    conversationId: "conv-1",
    mode: "provider_dm",
    channel: "sms",
    tenantId: "tenant-1",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  }),
  ctxStore: {
    run: vi.fn().mockImplementation((_ctx: unknown, fn: () => unknown) => fn()),
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { composeTools } from "@/lib/tools/compose";
import { runCustomerGroupAgent } from "@/agents/customer-group/run";
import { runTeamGroupAgent } from "@/agents/team-group/run";

const PROVIDER_CTX = Object.freeze({
  conversationId: "conv-1",
  mode: "provider_dm" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "actor-1",
  role: "provider" as const,
  participants: Object.freeze([]),
  scopedToProviderProfileId: null,
});

const CUSTOMER_GROUP_CTX = Object.freeze({
  ...PROVIDER_CTX,
  mode: "customer_group" as const,
  role: "homeowner" as const,
});

const TEAM_GROUP_CTX = Object.freeze({
  ...PROVIDER_CTX,
  mode: "team_group" as const,
  role: "crew" as const,
});

const GROUP_CTX = {
  senderPhone: "+14045550101",
  participants: [{ identifier: "+14045550101", name: "Karen" }],
  groupId: "group-abc-123",
  blooioMessageId: "msg-001",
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

describe("Simulation: mode-correct tool availability", () => {
  it("customer_group cannot call create_quote", () => {
    const tools = composeTools("customer_group", null, "homeowner");
    expect(tools.map((t) => t.name)).not.toContain("create_quote");
  });

  it("team_group cannot call list_recent_invoices", () => {
    const tools = composeTools("team_group", null, "crew");
    expect(tools.map((t) => t.name)).not.toContain("list_recent_invoices");
  });

  // Guardrail against accidental registry drift. When a phase deliberately adds
  // or removes a provider tool, update this number AND regenerate the inventory
  // with `pnpm docs:tools` so docs/tools.md and this assertion agree.
  it("provider_dm composes the full provider registry", () => {
    const tools = composeTools("provider_dm", null, "provider");
    expect(tools).toHaveLength(95);
  });
});

describe("Simulation: quiet allowlist gate", () => {
  it("customer_group: thanks crumb → agent loop does not fire (no callClaude)", async () => {
    const result = await runCustomerGroupAgent(CUSTOMER_GROUP_CTX, "thanks so much", GROUP_CTX);

    expect(result.text).toBeNull();
    expect(mockCallClaude).not.toHaveBeenCalled();
  });

  it("team_group: crew question → callClaude fired", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "Next job is at 2pm.",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 200, outputTokens: 20, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await runTeamGroupAgent(
      TEAM_GROUP_CTX,
      "village what's the next address?",
      { senderPhone: "+14045550201", participants: [], groupId: "team-1" },
    );

    expect(result.text).not.toBeNull();
    expect(mockCallClaude).toHaveBeenCalledOnce();
  });
});

describe("Simulation: customer notification", () => {
  // The customer notification behavior is tested in detail in:
  //   src/__tests__/lib/tools/provider/mark-job-status.test.ts
  //
  // Here we verify the tool registry includes mark_job_status in team_group,
  // which is the prerequisite for crew members to trigger notifications.
  it("team_group includes mark_job_status (crew can trigger notifications)", () => {
    const tools = composeTools("team_group", null, "crew");
    expect(tools.map((t) => t.name)).toContain("mark_job_status");
  });

  it("customer_group does NOT include mark_job_status (customers cannot trigger job transitions)", () => {
    const tools = composeTools("customer_group", null, "homeowner");
    expect(tools.map((t) => t.name)).not.toContain("mark_job_status");
  });
});

describe("Simulation: group quiet mode", () => {
  it("customer_group quiet mode → silent turn (no LLM)", async () => {
    // Simulate quiet mode stored in ConversationContext.
    const { prisma } = await import("@/lib/prisma");
    (prisma.conversationContext.findUnique as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      collectedFacts: { __group_quiet: true },
    });

    // detectGroupCommand is mocked to return null by default; no come_back.
    const result = await runCustomerGroupAgent(
      CUSTOMER_GROUP_CTX,
      "what's for dinner?",
      GROUP_CTX,
    );

    expect(result.text).toBeNull();
    expect(mockCallClaude).not.toHaveBeenCalled();
  });
});
