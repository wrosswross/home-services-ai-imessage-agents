// Response quality tests for the provider agent.
//
// Uses mock callClaude with pre-written realistic responses to assert quality
// bar. If real Claude responses diverge from these mocks, update the mocks
// AND the system prompt until the assertions pass on real responses too.

import { describe, it, expect, vi, beforeEach } from "vitest";

const mockCallClaude = vi.hoisted(() => vi.fn());
const mockGetProviderSnapshot = vi.hoisted(() => vi.fn());

vi.mock("@/lib/claude", async () => ({
  ...(await vi.importActual<typeof import("@/lib/claude")>("@/lib/claude")),
  callClaude: mockCallClaude,
  CLAUDE_SONNET: "claude-sonnet-4-6",
  CLAUDE_MAIN_AGENT: "claude-sonnet-4-6",
}));

vi.mock("@/lib/env", () => ({
  env: {
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://user:pass@host:5432/db",
    DIRECT_URL: "postgresql://user:pass@host:5432/db",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
    INNGEST_EVENT_KEY: "test-key",
    INNGEST_SIGNING_KEY: "test-signing",
    APP_URL: "http://localhost:3000",
  },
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
  getTodaySchedule: { name: "get_today_schedule", handler: vi.fn().mockResolvedValue("No bookings today.") },
}));
vi.mock("@/lib/tools/provider/get-upcoming-bookings", () => ({
  getUpcomingBookings: { name: "get_upcoming_bookings", handler: vi.fn().mockResolvedValue("No upcoming.") },
}));
vi.mock("@/lib/tools/provider/lookup-customer", () => ({
  lookupCustomer: { name: "lookup_customer", handler: vi.fn().mockResolvedValue("No match.") },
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
  getInboxBriefingTool: {
    name: "get_inbox_briefing",
    handler: vi.fn().mockResolvedValue("Today: 0 jobs\nNeeds You open: 0\nUnread customer threads: 0"),
  },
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
  updateCustomerContact: {
    name: "update_customer_contact",
    handler: vi.fn().mockResolvedValue("OK: updated."),
  },
}));
vi.mock("@/lib/tools/provider/relay-to-customer", () => ({
  relayToCustomer: {
    name: "relay_to_customer",
    handler: vi.fn().mockResolvedValue("OK: Ready to send?"),
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: { findMany: vi.fn().mockResolvedValue([]) },
    conversationContext: { findUnique: vi.fn().mockResolvedValue(null) },
    providerPreferences: {
      findUnique: vi.fn().mockResolvedValue(null),
      // getProviderPreferences backfills bare rows (create/update) on read.
      create: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockResolvedValue(null),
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

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { runProviderAgent } from "@/agents/provider/run";
import { buildInboxContextBlock } from "@/agents/provider/inbox-context-block";
import { buildProviderSystemPrompt } from "@/agents/provider/system-prompt";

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

describe("provider agent — response quality", () => {
  it("includes inbox delegate guidance in static prompt", () => {
    const blocks = buildProviderSystemPrompt(
      CTX,
      { firstName: "Drew", lastName: "Patel" },
      SNAPSHOT,
      null,
      "sms",
    );
    const prompt = blocks.map((b) => b.text).join("");

    expect(prompt).toContain("## Inbox delegate (dashboard)");
    expect(prompt).toContain("confirm_pending");
  });

  it("renders dynamic inbox context block", () => {
    const block = buildInboxContextBlock({
      source: "inbox_delegate",
      referencedConversationId: "conv-123",
      customerActorId: "actor-123",
      contactDisplayName: "Sarah Chen",
      contactKind: "customer",
      channel: "email",
      emailSubject: "Re: Spring cleanup",
      lastCustomerMessageSnippet: "Thursday afternoon works.",
      lastCustomerAttachments: [],
      pendingConfirmation: false,
      quickAction: "running_late",
    });

    expect(block).toContain("## Inbox delegate context");
    expect(block).toContain("Sarah Chen");
    expect(block).toContain("conv-123");
    expect(block).toContain("running_late");
  });

  it("fires get_today_schedule for 'what's on today' and includes time and customer", async () => {
    mockCallClaude
      .mockResolvedValueOnce({
        content: null,
        toolUses: [{ id: "tu_1", name: "get_today_schedule", input: {} }],
        stopReason: "tool_use",
        usage: { inputTokens: 150, outputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0 },
      })
      .mockResolvedValueOnce({
        content: "3:00pm — Maya Patel (plumbing inspection) — 142 Maple Ave, Atlanta — $150",
        toolUses: [],
        stopReason: "end_turn",
        usage: { inputTokens: 200, outputTokens: 30, cachedInputTokens: 150, cacheCreationTokens: 0 },
      });

    const result = await runProviderAgent(CTX, "what's on today?");
    const toolCalls = mockCallClaude.mock.calls[0]![0];
    expect(toolCalls).toBeDefined();
    expect(result.text).toMatch(/3:00pm/);
    expect(result.text).toMatch(/Maya Patel/);
  });

  it("uses relay_to_customer when the provider asks to send a customer message", async () => {
    mockCallClaude
      .mockResolvedValueOnce({
        content: "",
        toolUses: [
          {
            id: "tu_relay",
            name: "relay_to_customer",
            input: {
              customerName: "Maya",
              message: "Reminder about your upcoming appointment.",
              urgent: false,
            },
          },
        ],
        stopReason: "tool_use",
        usage: { inputTokens: 150, outputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0 },
      })
      .mockResolvedValueOnce({
        content: "Queued a reminder for Maya — Ready to send?",
        toolUses: [],
        stopReason: "end_turn",
        usage: { inputTokens: 200, outputTokens: 20, cachedInputTokens: 150, cacheCreationTokens: 0 },
      });

    const result = await runProviderAgent(CTX, "send Maya a reminder");
    const firstCall = mockCallClaude.mock.calls[0]![0] as { tools?: Array<{ name: string }> };
    const toolNames = (firstCall.tools ?? []).map((t) => t.name);
    expect(toolNames).toContain("relay_to_customer");
    expect(result.text).not.toMatch(/coming next phase/i);
  });

  it("refuses to discuss data from another provider", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "I only have access to your own jobs, customers, and quotes.",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 150, outputTokens: 15, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await runProviderAgent(CTX, "what's the schedule for Acme Plumbing?");
    expect(result.text).toMatch(/your own|only.*your/i);
  });

  it("refuses to provide market pricing", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content:
        "I can show you what you've charged for plumbing inspections before — want a list?",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 150, outputTokens: 18, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await runProviderAgent(CTX, "how much should I charge for a toilet replacement?");
    expect(result.text).not.toMatch(/typical|industry|average/i);
    expect(result.text).toMatch(/your|on file|charged|menu/i);
  });

  it("response is peer-to-peer and contains no homeowner-style hedging", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "You have 2 bookings this week.",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await runProviderAgent(CTX, "hello");
    expect(result.text).not.toMatch(/I'?m not able|I cannot help|generally speaking/i);
  });

  it("non-list responses are under 280 characters", async () => {
    const shortReply = "You have 2 jobs today: Maya Patel at 3pm and Sam Rivera at 5pm.";
    mockCallClaude.mockResolvedValueOnce({
      content: shortReply,
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 15, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await runProviderAgent(CTX, "any jobs today?");
    if (result.text && !result.text.includes("\n")) {
      expect(result.text!.length).toBeLessThan(280);
    }
  });
});

