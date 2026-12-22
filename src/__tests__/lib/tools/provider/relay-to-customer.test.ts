import { describe, it, expect, vi, beforeEach } from "vitest";

const mockLookupCustomer = vi.hoisted(() => vi.fn());
const mockGetCustomerReachability = vi.hoisted(() => vi.fn());
const mockConversationEventCreate = vi.hoisted(() => vi.fn());
const mockActorFindFirst = vi.hoisted(() => vi.fn());
const mockActorUpsert = vi.hoisted(() => vi.fn());
const mockConversationContextFindUnique = vi.hoisted(() => vi.fn());
const mockConversationContextUpsert = vi.hoisted(() => vi.fn());
const mockDispatchToCustomer = vi.hoisted(() => vi.fn());
const mockSyncRelayOutcomeToTask = vi.hoisted(() => vi.fn());
const mockConversationFindMany = vi.hoisted(() => vi.fn());
const mockFindInFlight = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/provider-data", () => ({
  lookupCustomer: mockLookupCustomer,
}));

vi.mock("@/lib/memory/reachability", () => ({
  getCustomerReachability: mockGetCustomerReachability,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findFirst: mockActorFindFirst, upsert: mockActorUpsert },
    conversationEvent: { create: mockConversationEventCreate },
    conversationContext: {
      findUnique: mockConversationContextFindUnique,
      upsert: mockConversationContextUpsert,
    },
    conversation: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: mockConversationFindMany,
    },
    message: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}));

vi.mock("@/lib/inbox/task-sync", () => ({
  syncRelayOutcomeToTask: mockSyncRelayOutcomeToTask,
}));

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    conversationId: "conv-1",
    tenantId: "tenant-1",
    mode: "provider_dm",
    channel: "sms",
    actorId: "provider-actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));

vi.mock("@/lib/delivery/dispatch-to-customer", () => ({
  dispatchToCustomer: mockDispatchToCustomer,
}));

vi.mock("@/lib/inbox/provider-active-customer-context", () => ({
  loadProviderActiveCustomerContext: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/inbox/conversation-customer-focus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/inbox/conversation-customer-focus")>();
  return {
    ...actual,
    loadConversationCustomerFocus: vi.fn().mockResolvedValue(null),
    refreshConversationFocusFromMessage: vi.fn().mockResolvedValue(null),
    updateFocusFromActiveCustomer: vi.fn(),
    updateFocusFromLookupCustomer: vi.fn(),
  };
});

vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/locale/preferred-language", () => ({
  loadProviderPreferredLanguage: vi.fn().mockResolvedValue("en"),
  loadCustomerPreferredLanguage: vi.fn().mockResolvedValue("en"),
}));

vi.mock("@/lib/locale/translate-message", () => ({
  translateOutboundMessage: vi.fn(async ({ text }: { text: string }) => text),
}));

vi.mock("@/lib/inbox/return-to-active-customer", () => ({
  finishSideCustomerTask: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/inbox/in-flight-customer-group", () => ({
  findInFlightCustomerGroup: mockFindInFlight,
}));

import type { AkTool } from "@/agents/shared/tools-adapter";
import { relayToCustomer } from "@/lib/tools/provider/relay-to-customer";

const handler = (relayToCustomer as unknown as AkTool).handler;

const CUSTOMER = {
  customerProfileId: "cp-1",
  userId: "user-1",
  firstName: "Karen",
  lastName: "Smith",
  phone: "+14045550100",
  email: "karen@example.com",
  city: "Atlanta",
  state: "GA",
  bookingsWithThisProvider: 3,
  lastBookingAt: new Date(),
  lastInvoiceStatus: null,
  clientNote: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockLookupCustomer.mockResolvedValue([CUSTOMER]);
  mockActorFindFirst.mockResolvedValue({ id: "actor-customer-1" });
  mockActorUpsert.mockResolvedValue({ id: "actor-customer-1" });
  mockGetCustomerReachability.mockResolvedValue({
    canSms: true,
    canEmail: true,
    channels: ["sms", "email"],
    smsConversationId: "sms-conv-1",
    emailConversationId: "email-conv-1",
  });
  mockConversationEventCreate.mockResolvedValue({ id: "ev-1" });
  mockConversationContextFindUnique.mockResolvedValue({ collectedFacts: {} });
  mockConversationContextUpsert.mockResolvedValue({});
  mockSyncRelayOutcomeToTask.mockResolvedValue(undefined);
  mockDispatchToCustomer.mockResolvedValue({
    ok: true,
    channel: "sms",
    messageId: "msg-1",
  });
  mockConversationFindMany.mockResolvedValue([]);
  mockFindInFlight.mockResolvedValue(null);
});

describe("relay_to_customer", () => {
  it("non-urgent relay returns confirmation without creating event", async () => {
    const result = await handler(
      { customerIdentifier: "Karen", message: "Running 10 min late", urgent: false },
      null,
    );

    expect(result).toContain("Send it?");
    expect(result).toContain("Karen");
    expect(result).toContain("sms");
    expect(mockConversationEventCreate).not.toHaveBeenCalled();
  });

  it("urgent relay to SMS-reachable customer creates event and confirms", async () => {
    const result = await handler(
      { customerIdentifier: "Karen", message: "On my way", urgent: true },
      null,
    );

    expect(result).toContain("OK:");
    // Vocabulary: a 2xx from the carrier API means ACCEPTED, not
    // delivered. The tool must not claim delivery it cannot confirm.
    expect(result).toContain("accepted for delivery");
    expect(result).not.toMatch(/\bdelivered\b/i);
    expect(result).toContain("Karen");
    expect(result).toContain("sms");

    expect(mockConversationEventCreate).toHaveBeenCalledOnce();
    const createCall = mockConversationEventCreate.mock.calls[0]![0];
    expect(createCall.data.kind).toBe("provider_relay");
    expect(createCall.data.customerActorId).toBe("actor-customer-1");
    expect(createCall.data.metadata).toEqual({
      channel: "sms",
      urgent: true,
      customerLanguage: "en",
    });
    expect(mockDispatchToCustomer).toHaveBeenCalledOnce();
    expect(mockDispatchToCustomer).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-1",
        customerActorId: "actor-customer-1",
        body: "On my way",
        channelPreference: "sms",
        idempotencyKey: expect.stringMatching(/^relay:tenant-1:actor-customer-1:/),
      }),
    );
  });

  it("urgent relay returns honest failure when dispatch fails", async () => {
    mockDispatchToCustomer.mockResolvedValueOnce({
      ok: false,
      reason: "customer_unreachable",
    });

    const result = await handler(
      { customerIdentifier: "Karen", message: "On my way", urgent: true },
      null,
    );

    expect(result).toBe(
      "FAILED: Could not reach Karen (customer_unreachable). Nothing was sent.",
    );
    expect(mockDispatchToCustomer).toHaveBeenCalledOnce();
  });

  it("urgent relay to email-only customer uses email channel", async () => {
    mockGetCustomerReachability.mockResolvedValueOnce({
      canSms: false,
      canEmail: true,
      channels: ["email"],
      smsConversationId: null,
      emailConversationId: "email-conv-1",
    });
    mockDispatchToCustomer.mockResolvedValueOnce({
      ok: true,
      channel: "email",
      messageId: "msg-email-1",
    });

    const result = await handler(
      { customerIdentifier: "Karen", message: "Schedule update", urgent: true },
      null,
    );

    expect(result).toContain("email");
    const createCall = mockConversationEventCreate.mock.calls[0]![0];
    expect(createCall.data.metadata.channel).toBe("email");
  });

  // "Email that to her" used to go out as a text: the channel came only from
  // thread context, so the provider had no way to ask for one.
  it("honors an explicitly requested channel over the thread's default", async () => {
    mockDispatchToCustomer.mockResolvedValueOnce({
      ok: true,
      channel: "email",
      messageId: "msg-email-2",
    });

    await handler(
      {
        customerIdentifier: "Karen",
        message: "Here is your booking link",
        urgent: true,
        channel: "email",
      },
      null,
    );

    expect(mockDispatchToCustomer).toHaveBeenCalledWith(
      expect.objectContaining({ channelPreference: "email" }),
    );
  });

  it("says the requested channel is unavailable instead of silently texting", async () => {
    mockGetCustomerReachability.mockResolvedValueOnce({
      canSms: true,
      canEmail: false,
      channels: ["sms"],
      smsConversationId: "sms-conv-1",
      emailConversationId: null,
    });

    const result = await handler(
      {
        customerIdentifier: "Karen",
        message: "Here is your booking link",
        urgent: true,
        channel: "email",
      },
      null,
    );

    expect(result).toContain("don't have an email address for Karen");
    expect(mockDispatchToCustomer).not.toHaveBeenCalled();
  });

  it("returns not-found when no customer matches", async () => {
    mockLookupCustomer.mockResolvedValueOnce([]);

    const result = await handler(
      { customerIdentifier: "Nobody", message: "Hello", urgent: false },
      null,
    );

    expect(result).toContain("No customer found");
    expect(result).toContain("Nobody");
  });

  it("returns 'no way to reach' error when nothing is on file", async () => {
    mockGetCustomerReachability.mockResolvedValueOnce({
      canSms: false,
      canEmail: false,
      channels: [],
      smsConversationId: null,
      emailConversationId: null,
      smsPhoneE164: null,
      smsBlockedReason: "no_phone",
    });

    const result = await handler(
      { customerIdentifier: "Karen", message: "Hey", urgent: false },
      null,
    );

    expect(result).toContain("doesn't have a phone number or email on file");
    expect(result).not.toContain("hasn't texted Village");
  });

  it("returns a distinct opt-out message when the customer is suppressed", async () => {
    mockGetCustomerReachability.mockResolvedValueOnce({
      canSms: false,
      canEmail: false,
      channels: [],
      smsConversationId: null,
      emailConversationId: null,
      smsPhoneE164: null,
      smsBlockedReason: "suppressed",
    });

    const result = await handler(
      { customerIdentifier: "Karen", message: "Hey", urgent: false },
      null,
    );

    expect(result).toContain("opted out of text messages");
  });

  it("returns numbered list when multiple customers match", async () => {
    mockLookupCustomer.mockResolvedValueOnce([
      { ...CUSTOMER, firstName: "Karen", lastName: "Smith" },
      { ...CUSTOMER, firstName: "Karen", lastName: "Jones", userId: "user-2" },
    ]);

    const result = await handler(
      { customerIdentifier: "Karen", message: "Test", urgent: false },
      null,
    );

    expect(result).toContain("Found 2 matches");
    expect(result).toContain("1. Karen Smith");
    expect(result).toContain("2. Karen Jones");
  });

  it("prompts for customer when customerIdentifier is missing", async () => {
    const result = await handler(
      { customerIdentifier: "", message: "Hello", urgent: false },
      null,
    );

    expect(result).toContain("Which customer should I message?");
  });

  it("prompts for message when message is missing", async () => {
    const result = await handler(
      { customerIdentifier: "Karen", message: "", urgent: false },
      null,
    );

    expect(result).toContain("What should I tell them?");
  });

  it("falls back to creating an Actor by phone when the customer has no linked-account actor yet", async () => {
    // No existing Actor is linked to this account (e.g. CRM contact never
    // texted before), but the CustomerRecord still has a phone on file.
    mockActorFindFirst.mockResolvedValueOnce(null);

    const result = await handler(
      { customerIdentifier: "Karen", message: "Hello", urgent: false },
      null,
    );

    expect(mockActorUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { phoneE164: "+14045550100" },
      }),
    );
    expect(result).toContain("Send it?");
    expect(result).not.toContain("Could not identify");
    expect(result).not.toContain("doesn't have a messaging profile yet");
  });

  it("resolves a CRM-only customer (no Village account) by phone instead of requiring userId", async () => {
    // public.customers CRM rows never carry a userId, so this exercises the
    // exact shape returned by lookupCustomerFromCrm.
    mockLookupCustomer.mockResolvedValueOnce([{ ...CUSTOMER, userId: null }]);
    mockActorFindFirst.mockResolvedValueOnce(null);

    const result = await handler(
      { customerIdentifier: "Karen", message: "Payment reminder", urgent: true },
      null,
    );

    expect(mockActorUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { phoneE164: "+14045550100" },
        create: expect.objectContaining({ phoneE164: "+14045550100", kind: "homeowner" }),
      }),
    );
    expect(mockDispatchToCustomer).toHaveBeenCalledWith(
      expect.objectContaining({ customerActorId: "actor-customer-1" }),
    );
    expect(result).toContain("accepted for delivery");
    expect(result).not.toMatch(/\bdelivered\b/i);
  });

  it("returns a helpful error when the customer has no userId, phone, or email on file", async () => {
    mockLookupCustomer.mockResolvedValueOnce([
      { ...CUSTOMER, userId: null, phone: null, email: null },
    ]);
    mockActorFindFirst.mockResolvedValueOnce(null);

    const result = await handler(
      { customerIdentifier: "Karen", message: "Hello", urgent: false },
      null,
    );

    expect(mockActorUpsert).not.toHaveBeenCalled();
    expect(result).toContain("doesn't have a phone or email on file");
  });

  it("resolves Remy via the live customer_group participant and dispatches there", async () => {
    mockLookupCustomer.mockResolvedValue([]);
    mockConversationFindMany.mockResolvedValue([
      {
        id: "5a3e0000-0000-4000-8000-000000000002",
        participants: [
          {
            actorId: "remy-actor",
            phoneE164: "+14151000001",
            email: null,
            actor: {
              id: "remy-actor",
              firstName: "Remy",
              lastName: null,
              phoneE164: "+14151000001",
              email: null,
            },
          },
        ],
      },
    ]);
    mockFindInFlight.mockResolvedValue({
      conversationId: "5a3e0000-0000-4000-8000-000000000002",
      customerActorId: "remy-actor",
      customerFirstName: "Remy",
      customerDisplayName: "Remy",
      lastInboundAt: new Date(),
    });
    mockActorFindFirst.mockResolvedValue(null);
    mockActorUpsert.mockResolvedValue({ id: "remy-actor" });

    const result = await handler(
      { customerIdentifier: "Remy", message: "Wed afternoon works, sorry for the mixup", urgent: true },
      null,
    );

    expect(mockDispatchToCustomer).toHaveBeenCalledWith(
      expect.objectContaining({
        customerActorId: "remy-actor",
        body: "Wed afternoon works, sorry for the mixup",
      }),
    );
    expect(result).toContain("Remy");
    expect(result).toContain("accepted for delivery");
  });

  it("asks which customer when Bryce is the target, Remy is in flight, and the message does not name Bryce", async () => {
    mockLookupCustomer.mockResolvedValue([
      {
        ...CUSTOMER,
        firstName: "Bryce",
        lastName: "Tran",
        email: "blake.rivers45@example.com",
      },
    ]);
    mockFindInFlight.mockResolvedValue({
      conversationId: "5a3e0000-0000-4000-8000-000000000002",
      customerActorId: "remy-actor",
      customerFirstName: "Remy",
      customerDisplayName: "Remy",
      lastInboundAt: new Date(),
    });

    const result = await handler(
      {
        customerIdentifier: "Bryce Tran",
        message: "Does 12pm work instead for the pressure washing visit?",
        urgent: true,
      },
      null,
    );

    expect(result).toContain("Remy");
    expect(result).toContain("Bryce");
    expect(result).not.toMatch(/^FAILED:/);
    expect(mockDispatchToCustomer).not.toHaveBeenCalled();
    expect(mockConversationEventCreate).not.toHaveBeenCalled();
  });
});
