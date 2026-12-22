import { describe, it, expect, vi, beforeEach } from "vitest";

const mockCallClaude = vi.hoisted(() => vi.fn());

vi.mock("@/lib/claude", async () => ({
  ...(await vi.importActual<typeof import("@/lib/claude")>("@/lib/claude")),
  callClaude: mockCallClaude,
  CLAUDE_MAIN_AGENT: "claude-sonnet-4-6",
}));

// Mock all tools so importing composeTools doesn't trigger env validation
// (web-research imports env.ts which requires APP_URL in test env).
vi.mock("@/lib/tools/homeowner/web-research", () => ({ webResearch: { name: "web_research", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/photo-triage", () => ({ photoTriage: { name: "photo_triage", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/find-local-pros", () => ({ findLocalPros: { name: "find_local_pros", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/record-task-fact", () => ({ recordTaskFact: { name: "record_task_fact", handler: vi.fn().mockResolvedValue("ok") } }));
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
    $queryRaw: vi.fn().mockResolvedValue([]),
    message: { findMany: vi.fn().mockResolvedValue([]) },
    conversation: { findFirst: vi.fn().mockResolvedValue(null) },
    conversationContext: { findUnique: vi.fn().mockResolvedValue(null) },
    conversationNeed: { findFirst: vi.fn().mockResolvedValue(null) },
    actor: {
      findUnique: vi.fn().mockResolvedValue({ firstName: "Mary", lastName: null, zip: "30301" }),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    inboxTask: { findMany: vi.fn().mockResolvedValue([]) },
    commitment: { findMany: vi.fn().mockResolvedValue([]) },
    conversationEvent: { findMany: vi.fn().mockResolvedValue([]) },
  },
}));

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(),
  ctxStore: {
    run: vi.fn().mockImplementation((_ctx: unknown, fn: () => unknown) => fn()),
  },
}));

// Keep the real exports (tool registries read the gated-name lists at import
// time) and replace only the message this test asserts on.
vi.mock("@/lib/settings/tool-policy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/settings/tool-policy")>()),
  disabledToolMessage: (name: string) => `disabled: ${name}`,
}));

vi.mock("@/lib/posthog/track", () => ({
  trackServerEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { runHomeownerAgent } from "@/agents/homeowner/run";
import { CLAUDE_HAIKU } from "@/lib/claude";

const CTX = Object.freeze({
  conversationId: "conv-1",
  mode: "homeowner_dm" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "actor-1",
  role: "homeowner" as const,
  participants: Object.freeze([]),
  scopedToProviderProfileId: null,
});

beforeEach(() => vi.clearAllMocks());

describe("runHomeownerAgent", () => {
  it("returns the final text reply from Claude", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "Happy to help with your leaky faucet! What zip code are you in?",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 200, outputTokens: 40, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await runHomeownerAgent(CTX, "my faucet is leaking");

    expect(result.text).toBe("Happy to help with your leaky faucet! What zip code are you in?");
    expect(result.toolCalls).toEqual([]);
    expect(mockCallClaude).toHaveBeenCalledOnce();
  });

  it("uses Haiku with thinking disabled for talk turns", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "Got it.",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    await runHomeownerAgent(CTX, "hello");
    expect(mockCallClaude.mock.calls[0]![0].model).toBe(CLAUDE_HAIKU);
    expect(mockCallClaude.mock.calls[0]![0].thinking).toBe("disabled");
  });

  it("passes the system prompt containing hard constraint to callClaude", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "Got it.",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    await runHomeownerAgent(CTX, "hello");

    const callArgs = mockCallClaude.mock.calls[0]![0];
    // system is now a TextBlockParam[]; static block is first, dynamic second.
    const systemBlocks = callArgs.system as Array<{ type: string; text: string }>;
    const fullSystem = systemBlocks.map((b) => b.text).join("\n");
    expect(fullSystem).toMatch(/Do NOT diagnose/);
  });

  it("returns null text when Claude returns null content (agent stays silent)", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: null,
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 80, outputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await runHomeownerAgent(CTX, "...");

    expect(result.text).toBeNull();
  });

  it("runs tool loop: calls Claude twice when first turn has a tool_use", async () => {
    mockCallClaude
      .mockResolvedValueOnce({
        content: null,
        toolUses: [{ id: "tu_1", name: "record_task_fact", input: { key: "zip", value: "30301" } }],
        stopReason: "tool_use",
        usage: { inputTokens: 150, outputTokens: 30, cachedInputTokens: 0, cacheCreationTokens: 0 },
      })
      .mockResolvedValueOnce({
        content: "I've noted your zip. Let me find plumbers near 30301.",
        toolUses: [],
        stopReason: "end_turn",
        usage: { inputTokens: 200, outputTokens: 50, cachedInputTokens: 180, cacheCreationTokens: 0 },
      });

    // Record task fact tool will throw "not found in tools" since tools are composed;
    // that's fine: the agent loop handles errors and continues.
    const result = await runHomeownerAgent(CTX, "30301");

    expect(mockCallClaude).toHaveBeenCalledTimes(2);
    expect(result.text).toContain("30301");
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]!.name).toBe("record_task_fact");
  });
});

describe("runHomeownerAgent: tapbacks and emoji", () => {
  const usage = { inputTokens: 80, outputTokens: 5, cachedInputTokens: 0, cacheCreationTokens: 0 };

  it("a tapback-only reply carries the reaction and no text", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "TAPBACK: love",
      toolUses: [],
      stopReason: "end_turn",
      usage,
    });
    const onTapback = vi.fn();

    const result = await runHomeownerAgent(CTX, "thank you so much!", { onTapback });

    expect(onTapback).toHaveBeenCalledWith("love");
    expect(result.reaction).toBe("love");
    expect(result.text).toBeNull();
    const system = (mockCallClaude.mock.calls[0]![0].system as Array<{ text: string }>)
      .map((b) => b.text)
      .join("");
    expect(system).toContain("TAPBACK: love");
  });

  it("keeps at most one emoji in a reply", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "You're all set 🎉 see you Thursday 😊",
      toolUses: [],
      stopReason: "end_turn",
      usage,
    });
    const result = await runHomeownerAgent(CTX, "great");
    expect(result.text).toBe("You're all set 🎉 see you Thursday");
  });
});
