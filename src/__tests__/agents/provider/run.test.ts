import { describe, it, expect, vi, beforeEach } from "vitest";

const mockCallClaude = vi.hoisted(() => vi.fn());
const mockGetProviderSnapshot = vi.hoisted(() => vi.fn());

vi.mock("@/lib/claude", () => ({
  callClaude: mockCallClaude,
  CLAUDE_MAIN_AGENT: "claude-sonnet-4-6",
}));

// Keep compose from importing the full tool graph (Blooio/env).
vi.mock("@/lib/tools/compose", () => ({
  composeTools: vi.fn().mockReturnValue([]),
}));

// Mock tools so importing composeTools doesn't trigger env.ts.
vi.mock("@/lib/tools/homeowner/web-research", () => ({ webResearch: { name: "web_research", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/photo-triage", () => ({ photoTriage: { name: "photo_triage", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/find-local-pros", () => ({ findLocalPros: { name: "find_local_pros", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/record-task-fact", () => ({ recordTaskFact: { name: "record_task_fact", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/record-identity", () => ({ recordIdentity: { name: "record_identity", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/request-callback", () => ({ requestCallback: { name: "request_callback", handler: vi.fn() } }));
vi.mock("@/lib/tools/homeowner/get-reviews-digest", () => ({ getReviewsDigest: { name: "get_reviews_digest", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/get-today-schedule", () => ({
  getTodaySchedule: { name: "get_today_schedule", handler: vi.fn().mockResolvedValue("Schedule empty.") },
}));
vi.mock("@/lib/tools/provider/get-upcoming-bookings", () => ({
  getUpcomingBookings: { name: "get_upcoming_bookings", handler: vi.fn().mockResolvedValue("None.") },
}));
vi.mock("@/lib/tools/provider/lookup-customer", () => ({
  lookupCustomer: { name: "lookup_customer", handler: vi.fn().mockResolvedValue("None.") },
}));
vi.mock("@/lib/tools/provider/list-recent-quotes", () => ({
  listRecentQuotes: { name: "list_recent_quotes", handler: vi.fn().mockResolvedValue("None.") },
}));
vi.mock("@/lib/tools/provider/list-recent-invoices", () => ({
  listRecentInvoices: { name: "list_recent_invoices", handler: vi.fn().mockResolvedValue("None.") },
}));
vi.mock("@/lib/tools/provider/get-service-menu", () => ({
  getServiceMenu: { name: "get_service_menu", handler: vi.fn().mockResolvedValue("Menu.") },
}));
vi.mock("@/lib/tools/provider/get-business-snapshot", () => ({
  getBusinessSnapshot: { name: "get_business_snapshot", handler: vi.fn().mockResolvedValue("Snapshot.") },
}));
vi.mock("@/lib/tools/provider/get-profit-breakdown", () => ({
  getProfitBreakdown: { name: "get_profit_breakdown", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/get-revenue-by-customer", () => ({
  getRevenueByCustomerTool: { name: "get_revenue_by_customer", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/get-storefront-views", () => ({
  getStorefrontViews: { name: "get_storefront_views", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/get-crew-payouts", () => ({
  getCrewCosts: { name: "get_crew_costs", handler: vi.fn() },
  getCrewPayouts: { name: "get_crew_payouts", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/get-crew-payroll", () => ({
  getCrewPayroll: { name: "get_crew_payroll", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/get-crew-schedule", () => ({ getCrewSchedule: { name: "get_crew_schedule", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/mark-crew-paid", () => ({ markCrewPaid: { name: "mark_crew_paid", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/assign-crew-to-job", () => ({ assignCrewToJob: { name: "assign_crew_to_job", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/get-crew-roster", () => ({
  getCrewRoster: { name: "get_crew_roster", handler: vi.fn().mockResolvedValue("No crew.") },
}));
vi.mock("@/lib/tools/provider/record-provider-fact", () => ({
  recordProviderFact: { name: "record_provider_fact", handler: vi.fn().mockResolvedValue("OK: saved.") },
}));
vi.mock("@/lib/tools/provider/get-inbox-briefing", () => ({
  getInboxBriefingTool: { name: "get_inbox_briefing", handler: vi.fn().mockResolvedValue("Briefing.") },
}));
vi.mock("@/lib/tools/provider/list-needs-you", () => ({
  listNeedsYou: { name: "list_needs_you", handler: vi.fn().mockResolvedValue("No open Needs You items.") },
}));
vi.mock("@/lib/tools/provider/list-unread-customer-threads", () => ({
  listUnreadCustomerThreadsTool: {
    name: "list_unread_customer_threads",
    handler: vi.fn().mockResolvedValue("No unread customer threads."),
  },
}));
vi.mock("@/lib/tools/provider/create-quote", () => ({
  createQuote: { name: "create_quote", handler: vi.fn().mockResolvedValue("OK: quote sent.") },
}));
vi.mock("@/lib/tools/provider/create-invoice", () => ({
  createInvoice: { name: "create_invoice", handler: vi.fn().mockResolvedValue("OK: invoice sent.") },
}));
vi.mock("@/lib/tools/provider/send-quote", () => ({
  sendQuote: { name: "send_quote", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/send-invoice", () => ({
  sendInvoice: { name: "send_invoice", handler: vi.fn() },
}));
vi.mock("@/lib/channels/blooio/adapter", () => ({
  blooioAdapter: { send: vi.fn() },
}));
vi.mock("@/lib/tools/provider/set-quote-scheduling", () => ({
  setQuoteScheduling: { name: "set_quote_scheduling", handler: vi.fn().mockResolvedValue("OK: scheduled.") },
}));
vi.mock("@/lib/tools/provider/mark-job-status", () => ({
  markJobStatus: { name: "mark_job_status", handler: vi.fn().mockResolvedValue("OK: updated.") },
}));
vi.mock("@/lib/tools/provider/update-availability", () => ({
  updateAvailability: { name: "update_availability", handler: vi.fn().mockResolvedValue("OK: updated.") },
}));
vi.mock("@/lib/tools/provider/get-availability", () => ({
  getAvailability: { name: "get_availability", handler: vi.fn().mockResolvedValue("Working hours: none saved.") },
  formatHoursSummary: () => "Working hours: none saved.",
}));
vi.mock("@/lib/tools/provider/get-todo-list", () => ({
  getTodoList: { name: "get_todo_list", handler: vi.fn().mockResolvedValue("Today's list is empty.") },
}));
vi.mock("@/lib/tools/provider/advance-todo", () => ({
  advanceTodo: { name: "advance_todo", handler: vi.fn().mockResolvedValue("OK.") },
}));
vi.mock("@/lib/tools/provider/record-client-note", () => ({
  recordClientNote: { name: "record_client_note", handler: vi.fn().mockResolvedValue("OK: noted.") },
}));
vi.mock("@/lib/tools/provider/add-job-expense", () => ({
  addJobExpense: { name: "add_job_expense", handler: vi.fn().mockResolvedValue("OK: logged.") },
}));
vi.mock("@/lib/tools/provider/update-customer-contact", () => ({
  updateCustomerContact: { name: "update_customer_contact", handler: vi.fn().mockResolvedValue("OK: updated.") },
}));
vi.mock("@/lib/tools/provider/relay-to-crew", () => ({
  relayToCrew: { name: "relay_to_crew", handler: vi.fn() },
}));
vi.mock("@/lib/tools/provider/relay-to-customer", () => ({
  relayToCustomer: { name: "relay_to_customer", handler: vi.fn() },
}));
vi.mock("@/lib/delivery/dispatch-to-crew", () => ({
  dispatchToCrew: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: { findMany: vi.fn().mockResolvedValue([]) },
    conversationContext: { findUnique: vi.fn().mockResolvedValue(null) },
    providerPreferences: {
      findUnique: vi.fn().mockResolvedValue({ quietHoursTimezone: "America/New_York" }),
      // getProviderPreferences backfills bare rows (create/update) on read.
      create: vi.fn().mockResolvedValue({ quietHoursTimezone: "America/New_York" }),
      update: vi.fn().mockResolvedValue({ quietHoursTimezone: "America/New_York" }),
    },
    actor: {
      findUnique: vi.fn().mockResolvedValue({ firstName: "Drew", lastName: "Patel" }),
    },
  },
}));

vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: mockGetProviderSnapshot,
  // Used by refreshConversationFocusFromMessage; empty result = no focus change.
  lookupCustomer: vi.fn().mockResolvedValue([]),
  getRecurringAvailability: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(),
  ctxStore: {
    run: vi.fn().mockImplementation((_ctx: unknown, fn: () => unknown) => fn()),
  },
}));

vi.mock("@/lib/context/agent-briefing", () => ({
  buildAgentBriefing: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/context/sibling-channel-bridge", () => ({
  buildSiblingChannelBridge: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

// Avoid pulling Blooio/env via dispatch-to-crew from pending-crew-relay.
vi.mock("@/lib/inbox/pending-crew-relay", () => ({
  getPendingCrewRelay: vi.fn().mockResolvedValue(null),
  tryExecutePendingCrewRelay: vi.fn().mockResolvedValue(null),
  buildPendingCrewRelayContextBlock: vi.fn().mockReturnValue(""),
  setPendingCrewRelay: vi.fn(),
  clearPendingCrewRelay: vi.fn(),
}));
vi.mock("@/lib/inbox/pending-relay", () => ({
  getPendingRelay: vi.fn().mockResolvedValue(null),
  tryExecutePendingRelay: vi.fn().mockResolvedValue(null),
  buildPendingRelayContextBlock: vi.fn().mockReturnValue(""),
  setPendingRelay: vi.fn(),
  clearPendingRelay: vi.fn(),
  isAffirmativeConfirmation: vi.fn().mockReturnValue(false),
}));
vi.mock("@/lib/inbox/pending-document-send", () => ({
  getPendingDocumentSend: vi.fn().mockResolvedValue(null),
  tryExecutePendingDocumentSend: vi.fn().mockResolvedValue(null),
  buildPendingDocumentSendContextBlock: vi.fn().mockReturnValue(""),
  setPendingDocumentSend: vi.fn(),
  clearPendingDocumentSend: vi.fn(),
}));

import { runProviderAgent } from "@/agents/provider/run";
import { prisma } from "@/lib/prisma";

const CTX = Object.freeze({
  conversationId: "conv-1",
  mode: "provider_dm" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "actor-1",
  role: "provider" as const,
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
  mockCallClaude.mockReset();
  mockGetProviderSnapshot.mockReset();
  mockGetProviderSnapshot.mockResolvedValue(SNAPSHOT);
});

describe("runProviderAgent", () => {
  it("returns the final text reply from Claude", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "You have 2 jobs today.",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 200, outputTokens: 30, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await runProviderAgent(CTX, "what's on today?");
    expect(result.text).toBe("You have 2 jobs today.");
    expect(result.toolCalls).toEqual([]);
  });

  it("uses Sonnet for the main agent loop", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "Done.",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 5, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    await runProviderAgent(CTX, "hi");
    expect(mockCallClaude.mock.calls[0]![0].model).toBe("claude-sonnet-4-6");
  });

  it("system prompt contains the hard constraint phrase", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "Done.",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 5, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    await runProviderAgent(CTX, "hi");
    const callArgs = mockCallClaude.mock.calls[0]![0];
    // system is a TextBlockParam[]: static block (cached) first, dynamic second.
    const systemBlocks = callArgs.system as Array<{ type: string; text: string; cache_control?: unknown }>;
    expect(systemBlocks[0]!.cache_control).toEqual({ type: "ephemeral" });
    expect(systemBlocks[1]!.cache_control).toBeUndefined();
    const fullSystem = systemBlocks.map((b) => b.text).join("");
    expect(fullSystem).toMatch(/Do NOT invent customer names/);
  });

  it("calls Claude twice when first turn has tool_use", async () => {
    mockCallClaude
      .mockResolvedValueOnce({
        content: null,
        toolUses: [{ id: "tu_1", name: "get_today_schedule", input: {} }],
        stopReason: "tool_use",
        usage: { inputTokens: 150, outputTokens: 20, cachedInputTokens: 0, cacheCreationTokens: 0 },
      })
      .mockResolvedValueOnce({
        content: "3:00pm — Maya Patel — 142 Maple Ave.",
        toolUses: [],
        stopReason: "end_turn",
        usage: { inputTokens: 200, outputTokens: 40, cachedInputTokens: 150, cacheCreationTokens: 0 },
      });

    const result = await runProviderAgent(CTX, "what's on today?");
    expect(mockCallClaude).toHaveBeenCalledTimes(2);
    expect(result.text).toContain("Maya Patel");
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]!.name).toBe("get_today_schedule");
  });

  it("requests disabled thinking for agent turns", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "Done.",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 5, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    await runProviderAgent(CTX, "hi");
    expect(mockCallClaude.mock.calls[0]![0].thinking).toBe("disabled");
  });

  it("replays rawAssistantContent (incl. thinking blocks) on the tool-result turn", async () => {
    const rawAssistantContent = [
      { type: "thinking", thinking: "Need the schedule first.", signature: "sig_1" },
      { type: "tool_use", id: "tu_1", name: "get_today_schedule", input: {} },
    ];
    mockCallClaude
      .mockResolvedValueOnce({
        content: null,
        toolUses: [{ id: "tu_1", name: "get_today_schedule", input: {} }],
        rawAssistantContent,
        stopReason: "tool_use",
        usage: { inputTokens: 150, outputTokens: 60, cachedInputTokens: 0, cacheCreationTokens: 0 },
      })
      .mockResolvedValueOnce({
        content: "You have one job at 3pm.",
        toolUses: [],
        rawAssistantContent: [{ type: "text", text: "You have one job at 3pm." }],
        stopReason: "end_turn",
        usage: { inputTokens: 220, outputTokens: 40, cachedInputTokens: 150, cacheCreationTokens: 0 },
      });

    await runProviderAgent(CTX, "what's on today?");

    // The second call's message history must contain the assistant turn
    // exactly as returned: thinking block first, signature intact.
    const secondCallMessages = mockCallClaude.mock.calls[1]![0].messages;
    const assistantTurn = secondCallMessages.find(
      (m: { role: string }) => m.role === "assistant",
    );
    expect(assistantTurn.content).toBe(rawAssistantContent);
  });

  it("handles null snapshot gracefully", async () => {
    mockGetProviderSnapshot.mockResolvedValueOnce(null);
    mockCallClaude.mockResolvedValueOnce({
      content: "I can't see your profile yet.",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await runProviderAgent(CTX, "hello");
    expect(result.text).not.toBeNull();
    const callArgs = mockCallClaude.mock.calls[0]![0];
    const systemBlocks = callArgs.system as Array<{ text: string }>;
    const fullSystem = systemBlocks.map((b) => b.text).join("");
    expect(fullSystem).toContain("No public.provider_profiles row is linked");
  });

  it("returns null text when Claude returns null content", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: null,
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 80, outputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await runProviderAgent(CTX, "...");
    expect(result.text).toBeNull();
  });
});

describe("runProviderAgent: tapbacks and emoji", () => {
  const usage = { inputTokens: 80, outputTokens: 5, cachedInputTokens: 0, cacheCreationTokens: 0 };
  const endTurn = (content: string) =>
    mockCallClaude.mockResolvedValueOnce({ content, toolUses: [], stopReason: "end_turn", usage });

  it("offers tapbacks only when the turn can deliver one, and passes the choice through", async () => {
    endTurn("TAPBACK: love");
    const onTapback = vi.fn();

    const result = await runProviderAgent(CTX, "thanks!!", { onTapback });

    const system = (mockCallClaude.mock.calls[0]![0].system as Array<{ text: string }>)
      .map((b) => b.text)
      .join("");
    expect(system).toContain("TAPBACK: love");
    expect(onTapback).toHaveBeenCalledWith("love");
    expect(result.text).toBeNull();
    expect(result.reaction).toBe("love");

    endTurn("Noted.");
    await runProviderAgent(CTX, "thanks!!");
    const plain = (mockCallClaude.mock.calls[1]![0].system as Array<{ text: string }>)
      .map((b) => b.text)
      .join("");
    expect(plain).not.toContain("TAPBACK:");
  });

  it("keeps at most one emoji in a reply", async () => {
    endTurn("Booked 🎉 see you Thursday 👍");
    const result = await runProviderAgent(CTX, "book it");
    expect(result.text).toBe("Booked 🎉 see you Thursday");
  });

  it("drops emoji when Village used one in its last few replies", async () => {
    vi.mocked(prisma.message.findMany).mockResolvedValueOnce([
      {
        direction: "outbound",
        body: "Nice work 👏",
        toolCalls: [],
        authorActorId: null,
        createdAt: new Date(),
      },
    ] as never);
    endTurn("All set 🎉");
    const result = await runProviderAgent(CTX, "done with the Smith job");
    expect(result.text).toBe("All set");
  });

  // Text written before tools is never sent; only the reply.
  it("sends only the final reply, not text written before tools", async () => {
    mockCallClaude
      .mockResolvedValueOnce({
        content: "Booked 🎉",
        toolUses: [{ id: "tu_1", name: "get_today_schedule", input: {} }],
        stopReason: "tool_use",
        usage,
      })
      .mockResolvedValueOnce({
        content: "Your afternoon is clear 👍",
        toolUses: [],
        stopReason: "end_turn",
        usage,
      });
    const sent: string[] = [];

    await runProviderAgent(CTX, "book it, am I free later?", {
      onThreadSend: (text) => {
        sent.push(text);
      },
    });

    expect(sent).toEqual(["Your afternoon is clear 👍"]);
  });
});
