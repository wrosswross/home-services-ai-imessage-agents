import { describe, it, expect, vi, beforeEach } from "vitest";
vi.mock("@/lib/gateway/deps", async () =>
  (await import("@/__tests__/helpers/gateway-memory")).gatewayDepsModuleMock(),
);

const mockCallClaude = vi.hoisted(() => vi.fn());
const mockSendOutboundEmail = vi.hoisted(() => vi.fn());
const mockSyncBooking = vi.hoisted(() => vi.fn());

vi.mock("@/lib/claude", () => ({
  callClaude: mockCallClaude,
  CLAUDE_MAIN_AGENT: "claude-sonnet-4-6",
}));

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(),
  ctxStore: {
    run: vi.fn().mockImplementation((_ctx: unknown, fn: () => unknown) => fn()),
  },
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: { findMany: vi.fn().mockResolvedValue([]) },
    conversationContext: {
      findUnique: vi.fn().mockResolvedValue(null),
      upsert: vi.fn().mockResolvedValue({}),
    },
    actor: {
      findUnique: vi.fn().mockResolvedValue({ firstName: "Drew", lastName: "Patel" }),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    channelEndpoint: {
      findFirst: vi.fn().mockResolvedValue({
        address: "jobs@patel-plumbing.village.agentmail.to",
      }),
    },
    providerPreferences: {
      findUnique: vi.fn().mockResolvedValue({ quietHoursTimezone: "America/New_York" }),
    },
  },
}));
vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: vi.fn().mockResolvedValue({
    businessName: "Patel Plumbing",
    ownerFirstName: "Drew",
    ownerLastName: "Patel",
  }),
  lookupCustomer: vi.fn().mockResolvedValue([]),
  getRecurringAvailability: vi.fn().mockResolvedValue([]),
  findRecentQuoteEmailByCustomerName: vi.fn().mockResolvedValue(null),
  getProviderPublicContact: vi.fn().mockResolvedValue({
    businessName: "Patel Plumbing",
    ownerFirstName: "Drew",
    bookingUrl: null,
    phone: null,
    email: "drew@patelplumbing.example.com",
  }),
}));
vi.mock("@/lib/inbox/provider-active-customer-context", () => ({
  loadProviderActiveCustomerContext: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: mockSendOutboundEmail,
  describeOutboundEmailFailure: (
    result: { status: string; reason?: string },
    context: string,
  ) => `${context} was not sent (${result.reason ?? result.status}).`,
}));
vi.mock("@/lib/calendar/sync-booking-from-invite", () => ({
  syncBookingFromCalendarInvite: mockSyncBooking,
}));
// The duplicate-visit guard looks for the customer's upcoming bookings; none here.
vi.mock("@/lib/calendar/thread-customer-bookings", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/calendar/thread-customer-bookings")>();
  return { ...actual, findUpcomingCustomerBookings: vi.fn().mockResolvedValue([]) };
});
vi.mock("@/lib/calendar/booking-invite-dispatch", () => ({
  upsertBookingCalendarInviteFromAgent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/calendar/scheduling-email-thread", () => ({
  linkCalendarInviteToEmailThread: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/calendar/calendar-facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/calendar/calendar-facts")>();
  return {
    ...actual,
    loadCollectedFacts: vi.fn().mockResolvedValue({}),
    mergeCollectedFacts: vi.fn().mockResolvedValue(undefined),
    parseCalendarFacts: vi.fn().mockReturnValue(null),
    calendarFactsToRecord: vi.fn((f: unknown) => f),
  };
});

// Only the calendar tool - mirrors the SMS thread tool call, not the full registry.
vi.mock("@/lib/tools/homeowner/web-research", () => ({ webResearch: { name: "web_research" } }));
vi.mock("@/lib/tools/homeowner/photo-triage", () => ({ photoTriage: { name: "photo_triage" } }));
vi.mock("@/lib/tools/homeowner/find-local-pros", () => ({ findLocalPros: { name: "find_local_pros" } }));
vi.mock("@/lib/tools/homeowner/record-task-fact", () => ({ recordTaskFact: { name: "record_task_fact" } }));
vi.mock("@/lib/tools/homeowner/record-identity", () => ({ recordIdentity: { name: "record_identity" } }));
vi.mock("@/lib/tools/homeowner/request-callback", () => ({ requestCallback: { name: "request_callback" } }));
vi.mock("@/lib/tools/homeowner/get-reviews-digest", () => ({ getReviewsDigest: { name: "get_reviews_digest" } }));
vi.mock("@/lib/tools/provider/get-today-schedule", () => ({ getTodaySchedule: { name: "get_today_schedule" } }));
vi.mock("@/lib/tools/provider/get-upcoming-bookings", () => ({ getUpcomingBookings: { name: "get_upcoming_bookings" } }));
vi.mock("@/lib/tools/provider/lookup-customer", () => ({ lookupCustomer: { name: "lookup_customer" } }));
vi.mock("@/lib/tools/provider/list-recent-quotes", () => ({ listRecentQuotes: { name: "list_recent_quotes" } }));
vi.mock("@/lib/tools/provider/list-recent-invoices", () => ({ listRecentInvoices: { name: "list_recent_invoices" } }));
vi.mock("@/lib/tools/provider/get-service-menu", () => ({ getServiceMenu: { name: "get_service_menu" } }));
vi.mock("@/lib/tools/provider/get-business-snapshot", () => ({ getBusinessSnapshot: { name: "get_business_snapshot" } }));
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
vi.mock("@/lib/tools/provider/get-crew-roster", () => ({ getCrewRoster: { name: "get_crew_roster" } }));
vi.mock("@/lib/tools/provider/record-provider-fact", () => ({ recordProviderFact: { name: "record_provider_fact" } }));
vi.mock("@/lib/tools/provider/get-inbox-briefing", () => ({ getInboxBriefingTool: { name: "get_inbox_briefing", handler: vi.fn().mockResolvedValue("Briefing.") } }));
vi.mock("@/lib/tools/provider/list-needs-you", () => ({ listNeedsYou: { name: "list_needs_you", handler: vi.fn().mockResolvedValue("No open Needs You items.") } }));
vi.mock("@/lib/tools/provider/list-unread-customer-threads", () => ({ listUnreadCustomerThreadsTool: { name: "list_unread_customer_threads", handler: vi.fn().mockResolvedValue("No unread.") } }));
vi.mock("@/lib/tools/provider/create-quote", () => ({ createQuote: { name: "create_quote" } }));
vi.mock("@/lib/tools/provider/create-invoice", () => ({ createInvoice: { name: "create_invoice" } }));
vi.mock("@/lib/tools/provider/set-quote-scheduling", () => ({ setQuoteScheduling: { name: "set_quote_scheduling" } }));
vi.mock("@/lib/tools/provider/mark-job-status", () => ({ markJobStatus: { name: "mark_job_status" } }));
vi.mock("@/lib/tools/provider/update-availability", () => ({ updateAvailability: { name: "update_availability" } }));
vi.mock("@/lib/tools/provider/get-availability", () => ({
  getAvailability: { name: "get_availability", handler: vi.fn() },
  formatHoursSummary: () => "Working hours: none saved.",
}));
vi.mock("@/lib/tools/provider/get-todo-list", () => ({ getTodoList: { name: "get_todo_list", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/advance-todo", () => ({ advanceTodo: { name: "advance_todo", handler: vi.fn() } }));
vi.mock("@/lib/tools/provider/record-client-note", () => ({ recordClientNote: { name: "record_client_note" } }));
vi.mock("@/lib/tools/provider/add-job-expense", () => ({ addJobExpense: { name: "add_job_expense" } }));
vi.mock("@/lib/tools/provider/update-customer-contact", () => ({
  updateCustomerContact: { name: "update_customer_contact" },
}));

import { runAgentLoop } from "@/agents/shared/run-loop";
import { sendCalendarInvite } from "@/lib/tools/provider/send-calendar-invite";
import { requireCtx } from "@/lib/context";

const CTX = Object.freeze({
  conversationId: "conv-nora",
  mode: "provider_dm" as const,
  channel: "sms" as const,
  tenantId: "tenant-A",
  actorId: "actor-1",
  role: "provider" as const,
  participants: Object.freeze([]),
  scopedToProviderProfileId: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireCtx).mockReturnValue(CTX);
  mockSendOutboundEmail.mockResolvedValue({
    messageId: "em-1",
    threadId: "th-1",
    status: "sent",
  });
  mockSyncBooking.mockResolvedValue({ status: "saved", bookingId: "booking-schedule-1", created: true, calendarVisible: true });
});

describe("calendar invite SMS scenario (runAgentLoop)", () => {
  it("schedules without email, then can email invite on a later turn with newEvent", async () => {
    mockCallClaude
      .mockResolvedValueOnce({
        content: null,
        toolUses: [
          {
            id: "tu_1",
            name: "send_calendar_invite",
            input: {
              title: "Quote visit - Nora Flanagan",
              startIso: "2026-06-05T14:00:00-04:00",
              durationMinutes: 60,
              location: "560 Telford Place Atlanta GA 30342",
              customerName: "Nora Flanagan",
            },
          },
        ],
        stopReason: "tool_use",
        usage: { inputTokens: 100, outputTokens: 20, cachedInputTokens: 0, cacheCreationTokens: 0 },
      })
      .mockResolvedValueOnce({
        content: "Done - Nora is on your calendar Thursday at 2pm (no email invite).",
        toolUses: [],
        stopReason: "end_turn",
        usage: { inputTokens: 140, outputTokens: 25, cachedInputTokens: 0, cacheCreationTokens: 0 },
      });

    const result = await runAgentLoop({
      ctx: CTX,
      system: "Provider assistant",
      tools: [sendCalendarInvite as Parameters<typeof runAgentLoop>[0]["tools"][number]],
      body: "Put Nora Flanagan on my calendar Thursday 2pm. No email.",
      history: [],
      agentName: "provider_agent",
    });

    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]!.result).toMatch(/^OK: Added .* on the Village calendar/);
    expect(result.toolCalls[0]!.result).toContain("drew@patelplumbing.example.com");
    expect(mockSendOutboundEmail).toHaveBeenCalledOnce();
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({ toEmail: "drew@patelplumbing.example.com", ccProviderEmail: false }),
    );
    expect(mockSyncBooking).toHaveBeenCalledOnce();
    expect(result.text).toContain("calendar");
  });

  it("sends .ics when email is provided", async () => {
    mockCallClaude
      .mockResolvedValueOnce({
        content: null,
        toolUses: [
          {
            id: "tu_1",
            name: "send_calendar_invite",
            input: {
              title: "Quote visit - Nora Flanagan",
              startIso: "2026-06-05T14:00:00-04:00",
              durationMinutes: 60,
              attendeeEmails: ["avery@village.example.com"],
              location: "560 Telford Place Atlanta GA 30342",
            },
          },
        ],
        stopReason: "tool_use",
        usage: { inputTokens: 120, outputTokens: 30, cachedInputTokens: 0, cacheCreationTokens: 0 },
      })
      .mockResolvedValueOnce({
        content: "Done - calendar invite sent to avery@village.example.com for Thursday at 2pm.",
        toolUses: [],
        stopReason: "end_turn",
        usage: { inputTokens: 140, outputTokens: 25, cachedInputTokens: 0, cacheCreationTokens: 0 },
      });

    const result = await runAgentLoop({
      ctx: CTX,
      system: "Provider assistant",
      tools: [sendCalendarInvite as Parameters<typeof runAgentLoop>[0]["tools"][number]],
      body: "Schedule Nora. Email avery@village.example.com. Thursday 2pm.",
      history: [],
      agentName: "provider_agent",
    });

    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]!.result).toContain("The customer was sent an invite at");
    expect(mockSendOutboundEmail).toHaveBeenCalledOnce();
    expect(result.text).toContain("avery@village.example.com");
  });
});
