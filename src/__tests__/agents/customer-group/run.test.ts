// Tests for runCustomerGroupAgent.

import { describe, it, expect, vi, beforeEach } from "vitest";

import { stubBlooioClient } from "@/__tests__/helpers/blooio-client-mock";

const mockCallClaude = vi.hoisted(() => vi.fn());
const mockClassifyGroupInbound = vi.hoisted(() => vi.fn());
const mockGetProviderSnapshot = vi.hoisted(() => vi.fn());
const mockMessageCount = vi.hoisted(() => vi.fn());
const mockResolveTenantCustomerName = vi.hoisted(() => vi.fn());
const mockBuildAgentBriefing = vi.hoisted(() => vi.fn());
const mockBuildCustomerGroupSystemPrompt = vi.hoisted(() => vi.fn());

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
}));

vi.mock("@/lib/scheduling/timezone", () => ({
  getProviderTimezone: vi.fn().mockResolvedValue("America/New_York"),
  buildSchedulingClockBlock: vi.fn(
    () =>
      "## Clock (authoritative for scheduling)\nRight now: Tuesday, 2026-09-08 11:00 PM (America/New_York)",
  ),
}));

vi.mock("@/lib/identity/customer-name", () => ({
  resolveTenantCustomerName: mockResolveTenantCustomerName,
}));

// Mock all tools.
vi.mock("@/lib/tools/homeowner/web-research", () => ({ webResearch: { name: "web_research", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/photo-triage", () => ({ photoTriage: { name: "photo_triage", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/find-local-pros", () => ({ findLocalPros: { name: "find_local_pros", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/record-task-fact", () => ({ recordTaskFact: { name: "record_task_fact", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/record-identity", () => ({ recordIdentity: { name: "record_identity", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/request-callback", () => ({
  requestCallback: { name: "request_callback", handler: vi.fn() },
}));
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

// The mute state lives in its own module (shared with the group policy).
vi.mock("@/lib/group/group-mute", () => ({
  isGroupMuted: vi.fn().mockResolvedValue(false),
  setGroupMuted: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: {
      findMany: vi.fn().mockResolvedValue([]),
      count: mockMessageCount,
    },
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
    blooioSendMessage: vi
      .fn()
      .mockResolvedValue({ status: "accepted", messageSid: "sid" }),
    // NOTE: no blooioSendMedia override. It is a private helper inside
    // blooio/adapter.ts, not a client export. The old hand-written mock stubbed
    // a symbol that never existed.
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

vi.mock("@/lib/context/agent-briefing", () => ({
  buildAgentBriefing: mockBuildAgentBriefing,
}));

vi.mock("@/agents/customer-group/system-prompt", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/agents/customer-group/system-prompt")>();
  mockBuildCustomerGroupSystemPrompt.mockImplementation(
    ((...args: unknown[]) =>
      actual.buildCustomerGroupSystemPrompt(
        ...(args as Parameters<typeof actual.buildCustomerGroupSystemPrompt>),
      )) as typeof actual.buildCustomerGroupSystemPrompt,
  );
  return {
    ...actual,
    buildCustomerGroupSystemPrompt: mockBuildCustomerGroupSystemPrompt,
  };
});

const mockHandleRescheduleConsent = vi.hoisted(() => vi.fn());
vi.mock("@/lib/calendar/handle-reschedule-consent", () => ({
  handleCustomerRescheduleConsent: mockHandleRescheduleConsent,
}));

import { runCustomerGroupAgent } from "@/agents/customer-group/run";
import { buildCustomerGroupSystemPrompt } from "@/agents/customer-group/system-prompt";
import { blooioSendReaction } from "@/lib/channels/blooio/client";
import { composeTools } from "@/lib/tools/compose";

const CTX = Object.freeze({
  conversationId: "conv-group-1",
  mode: "customer_group" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "actor-1",
  role: "homeowner" as const,
  participants: Object.freeze([]),
  scopedToProviderProfileId: null,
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
  mockHandleRescheduleConsent.mockResolvedValue(null);
  mockMessageCount.mockResolvedValue(0);
  mockResolveTenantCustomerName.mockResolvedValue("Karen Williams");
  mockBuildAgentBriefing.mockResolvedValue(null);
});

describe("runCustomerGroupAgent", () => {
  it("provider committing a time without saying Village still runs the agent", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "Thursday at 2pm is on the book.",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 200, outputTokens: 30, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });
    const providerCtx = {
      ...CTX,
      role: "provider" as const,
      actorId: "provider-actor-1",
      participants: [
        {
          actorId: "provider-actor-1",
          role: "provider" as const,
          name: "Drew Patel",
        },
        {
          actorId: "customer-actor-1",
          role: "homeowner" as const,
          name: null,
        },
      ],
    };

    const result = await runCustomerGroupAgent(
      providerCtx,
      "I'll be there at 2",
      { ...GROUP_CTX, senderPhone: "+14045550100" },
    );

    expect(result.text).toContain("2pm");
    expect(mockBuildAgentBriefing).toHaveBeenCalledWith(
      expect.objectContaining({
        customerActorId: "customer-actor-1",
        customerName: "Karen Williams",
      }),
    );
    expect(mockClassifyGroupInbound).not.toHaveBeenCalled();
    expect(mockCallClaude).toHaveBeenCalledOnce();
    expect(mockBuildCustomerGroupSystemPrompt).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      false,
      "sms",
      null,
      expect.objectContaining({ timezone: "America/New_York" }),
      expect.objectContaining({
        providerInRoom: true,
        providerFirstName: "Drew",
      }),
    );
  });

  it("allowlist skips thanks without calling the agent", async () => {
    const result = await runCustomerGroupAgent(CTX, "thanks!", GROUP_CTX);

    expect(result.text).toBeNull();
    expect(mockCallClaude).not.toHaveBeenCalled();
    expect(blooioSendReaction).toHaveBeenCalledWith(
      GROUP_CTX.groupId,
      GROUP_CTX.blooioMessageId,
      "like",
    );
  });

  it("runs the agent for a booking question without a Haiku lobby", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "Your appointment is tomorrow at 10am.",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 200, outputTokens: 30, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await runCustomerGroupAgent(
      CTX,
      "hey village what time is the appointment?",
      GROUP_CTX,
    );

    expect(result.text).toContain("10am");
    expect(mockCallClaude).toHaveBeenCalledOnce();
    const callArgs = mockCallClaude.mock.calls[0]![0];
    expect(callArgs.system).toContain("on behalf of");
    expect(callArgs.model).toBe("claude-sonnet-4-6");
    expect(callArgs.thinking).toBe("disabled");
  });

  it("customer group system prompt contains 'on behalf of' identity phrase", () => {
    const prompt = buildCustomerGroupSystemPrompt(
      {
        ...CTX,
        participants: [
          { actorId: "actor-1", role: "homeowner" as const, name: "Karen" },
          { actorId: "provider-1", role: "provider" as const, name: "Drew" },
        ],
      },
      SNAPSHOT,
      false,
      "sms",
      null,
      {
        now: new Date("2026-09-09T03:00:00.000Z"),
        timezone: "America/New_York",
      },
    );
    expect(prompt).toMatch(/on behalf of/i);
    expect(prompt).toContain("request_callback");
    expect(prompt).toMatch(/judgment/i);
    expect(prompt).toMatch(/before or between tool calls/i);
    expect(prompt).toMatch(/Never write plans, date math, tool names or tool outcomes/);
    expect(prompt).toMatch(/one moment/i);
    expect(prompt).toMatch(/good assistant in the room/i);
    expect(prompt).toMatch(/exactly SILENT/i);
    // Quiet unless addressed; never relay the customer to the owner.
    expect(prompt).toMatch(/Never repeat or relay what the customer said back to the provider/);
    expect(prompt).not.toMatch(/Do not wait to be named/);
    expect(prompt).toMatch(/Never claim a cancel/i);
    expect(prompt).toMatch(/lighthearted line/i);
    expect(prompt).toContain("Current sender: Karen (homeowner)");
    expect(prompt).toContain("Karen: homeowner");
    expect(prompt).toContain("Drew: provider");
    expect(prompt).toContain("Clock (authoritative for scheduling)");
    expect(prompt).toMatch(/old "today"/i);
    expect(prompt).not.toMatch(/are we still on Thursday/i);
  });

  it("create_quote is NOT in the customer_group tool set", () => {
    const tools = composeTools("customer_group", null, "homeowner");
    const names = tools.map((t) => t.name);
    expect(names).not.toContain("create_quote");
  });

  it("customer_group exposes scheduling coordination tools but not holds", () => {
    const tools = composeTools("customer_group", null, "homeowner");
    const names = tools.map((t) => t.name);
    expect(names).toContain("check_scheduling_availability");
    expect(names).toContain("reschedule_calendar_invite");
    expect(names).toContain("request_callback");
    expect(names).toContain("request_scope_change");
    expect(names).toContain("get_provider_service_menu");
    expect(names).not.toContain("hold_calendar_slot");
  });

  it("active reschedule consent runs before the group agent", async () => {
    mockHandleRescheduleConsent.mockResolvedValueOnce({
      handled: true,
      decision: "accepted",
      text: "Thanks, you are all set for the new time.",
      toolCalls: [],
    });

    const result = await runCustomerGroupAgent(CTX, "yes", GROUP_CTX);

    expect(result.text).toContain("all set");
    expect(mockHandleRescheduleConsent).toHaveBeenCalledWith(
      CTX,
      "yes",
      GROUP_CTX.blooioMessageId,
    );
    expect(mockClassifyGroupInbound).not.toHaveBeenCalled();
    expect(mockCallClaude).not.toHaveBeenCalled();
  });

  it("SILENT agent reply posts nothing and skips the first-touch greeting", async () => {
    mockMessageCount.mockResolvedValueOnce(1);
    mockCallClaude.mockResolvedValueOnce({
      content:
        "This is about the kids' soccer schedule, not the service visit.\n\nSILENT",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 200, outputTokens: 8, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });
    const onThreadSend = vi.fn();

    const result = await runCustomerGroupAgent(
      CTX,
      "kids have soccer Thursday so we'll be out",
      { ...GROUP_CTX, onThreadSend },
    );

    expect(result.text).toBeNull();
    expect(result.threadSent).not.toBe(true);
    expect(onThreadSend).not.toHaveBeenCalled();
    expect(mockCallClaude).toHaveBeenCalledOnce();
  });

  it("starts the briefing without waiting on the first-touch read", async () => {
    // Pre-model reads are independent; sequential awaits cost one DB round
    // trip each before Sonnet on every group reply.
    let releaseCount: (n: number) => void = () => {};
    mockMessageCount.mockReturnValueOnce(
      new Promise<number>((resolve) => {
        releaseCount = resolve;
      }),
    );
    mockCallClaude.mockResolvedValueOnce({
      content: "Your appointment is at 10am.",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 200, outputTokens: 30, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const pending = runCustomerGroupAgent(CTX, "hey village what time?", GROUP_CTX);
    await vi.waitFor(() => expect(mockMessageCount).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(mockBuildAgentBriefing).toHaveBeenCalledOnce());
    expect(mockCallClaude).not.toHaveBeenCalled();

    releaseCount(1);
    const result = await pending;
    expect(result.text).toBe("Your appointment is at 10am.");
    expect(mockCallClaude).toHaveBeenCalledOnce();
  });

  it("first-touch greeting is prepended when no prior outbound messages", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "Your appointment is at 10am.",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 200, outputTokens: 30, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await runCustomerGroupAgent(
      CTX,
      "hey village what time?",
      GROUP_CTX,
    );

    // First touch: the one-line intro is prepended.
    expect(result.text).toMatch(/^This is Patel Plumbing's assistant\./);
    expect(result.text).toContain("Your appointment is at 10am.");
  });

  it("no intro once the owner has written in the group", async () => {
    mockMessageCount.mockImplementation(async ({ where }: { where: { direction: string } }) =>
      where.direction === "inbound" ? 1 : 0,
    );
    mockCallClaude.mockResolvedValueOnce({
      content: "Your appointment is at 10am.",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 200, outputTokens: 30, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });
    const ownerCtx = {
      ...CTX,
      participants: [...CTX.participants, { actorId: "owner-actor", role: "provider", name: "Raj Patel" }],
    } as never;
    const result = await runCustomerGroupAgent(ownerCtx, "hey village what time?", GROUP_CTX);
    expect(result.text).toBe("Your appointment is at 10am.");
  });
});
