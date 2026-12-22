import { describe, it, expect, vi, beforeEach } from "vitest";
vi.mock("@/lib/gateway/deps", async () =>
  (await import("@/__tests__/helpers/gateway-memory")).gatewayDepsModuleMock(),
);

const mockSyncBooking = vi.hoisted(() => vi.fn());
const mockPrefsFindUnique = vi.hoisted(() => vi.fn().mockResolvedValue(null));
const mockSendOutboundEmail = vi.hoisted(() => vi.fn());
const mockLookupCustomer = vi.hoisted(() => vi.fn());
const mockFindRecentQuoteEmail = vi.hoisted(() => vi.fn());
const mockLoadActiveCustomer = vi.hoisted(() => vi.fn());
const mockGetProviderSnapshot = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ state: "GA", businessName: "Avery's Home Services" }),
);
const mockMergeFacts = vi.hoisted(() => vi.fn());
const mockLoadFacts = vi.hoisted(() => vi.fn());
const mockParseFacts = vi.hoisted(() => vi.fn());
const mockFactsToRecord = vi.hoisted(() => vi.fn((f: unknown) => f));
const mockUpsertInviteRow = vi.hoisted(() => vi.fn());
const mockLoadGroupContacts = vi.hoisted(() => vi.fn());
const mockEnsureGroupName = vi.hoisted(() => vi.fn());
const mockRecordApproval = vi.hoisted(() => vi.fn());
const mockTextConfirmation = vi.hoisted(() => vi.fn());
const mockFindUpcoming = vi.hoisted(() => vi.fn());

const PROVIDER_DM_CTX = {
  tenantId: "tenant-A",
  conversationId: "conv-nora",
  mode: "provider_dm",
  channel: "sms",
  actorId: "actor-1",
  role: "provider",
  participants: [],
  scopedToProviderProfileId: null,
};

// Mutable so a test can move the same tool into a customer_group.
const mockCtx = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => mockCtx.current),
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    channelEndpoint: {
      findFirst: vi.fn().mockResolvedValue({
        address: "jobs@patel-plumbing.village.agentmail.to",
      }),
    },
    actor: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
    conversationContext: {
      findUnique: vi.fn().mockResolvedValue(null),
      upsert: vi.fn().mockResolvedValue({}),
    },
    providerPreferences: {
      // No row: customer invites fall back to their default (on).
      findUnique: mockPrefsFindUnique,
    },
  },
}));
vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: mockSendOutboundEmail,
  describeOutboundEmailFailure: (
    result: { status: string; reason?: string },
    context: string,
  ) => `${context} was not sent (${result.reason ?? result.status}).`,
}));
vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: mockGetProviderSnapshot,
  lookupCustomer: mockLookupCustomer,
  findRecentQuoteEmailByCustomerName: mockFindRecentQuoteEmail,
  getProviderPublicContact: vi.fn().mockResolvedValue({
    businessName: "Avery's Home Services",
    ownerFirstName: "Avery",
    bookingUrl: null,
    phone: null,
    email: "tobin@example.com",
  }),
}));
vi.mock("@/lib/inbox/provider-active-customer-context", () => ({
  loadProviderActiveCustomerContext: mockLoadActiveCustomer,
}));
vi.mock("@/lib/scheduling/timezone", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/scheduling/timezone")>();
  return {
    ...actual,
    getProviderTimezone: vi.fn().mockResolvedValue("America/New_York"),
  };
});
vi.mock("@/lib/calendar/calendar-facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/calendar/calendar-facts")>();
  return {
    ...actual,
    loadCollectedFacts: mockLoadFacts,
    mergeCollectedFacts: mockMergeFacts,
    parseCalendarFacts: mockParseFacts,
    calendarFactsToRecord: mockFactsToRecord,
  };
});
vi.mock("@/lib/calendar/sync-booking-from-invite", () => ({
  syncBookingFromCalendarInvite: mockSyncBooking,
}));
vi.mock("@/lib/calendar/booking-invite-dispatch", () => ({
  upsertBookingCalendarInviteFromAgent: mockUpsertInviteRow,
}));
vi.mock("@/lib/calendar/scheduling-email-thread", () => ({
  linkCalendarInviteToEmailThread: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/group/group-customer-contact", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/group/group-customer-contact")>();
  return {
    ...actual,
    loadGroupCustomerContacts: mockLoadGroupContacts,
    ensureGroupCustomerName: mockEnsureGroupName,
  };
});
vi.mock("@/lib/calendar/thread-customer-bookings", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/calendar/thread-customer-bookings")>();
  return { ...actual, findUpcomingCustomerBookings: mockFindUpcoming };
});
vi.mock("@/lib/calendar/agent-booking-confirmation-sms", () => ({
  textCustomerBookingConfirmation: mockTextConfirmation,
}));
vi.mock("@/lib/calendar/scheduling-approval", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/calendar/scheduling-approval")>();
  return {
    ...actual,
    recordSchedulingApproval: mockRecordApproval,
  };
});

import { sendCalendarInvite } from "@/lib/tools/provider/send-calendar-invite";

const handler = (
  sendCalendarInvite as { handler: (i: unknown, o: unknown) => Promise<string> }
).handler;

/** May 31 2026 (Sunday) → "next week Thursday" = 2026-06-05 2pm Eastern */
const NORA_SCENARIO = {
  title: "Quote visit - Nora Flanagan",
  startIso: "2026-06-05T14:00:00-04:00",
  durationMinutes: 60,
  attendeeEmails: ["avery@village.example.com"],
  location: "560 Telford Place Atlanta GA 30342",
};

const REMY_CONTACT = {
  actorId: "actor-remy",
  participantId: "participant-remy",
  displayName: "Remy",
  email: "remy@example.com",
  phoneE164: "+14151000001",
};

function groupCtx(role: "provider" | "homeowner") {
  return {
    ...PROVIDER_DM_CTX,
    conversationId: "conv-remy-group",
    mode: "customer_group",
    role,
    actorId: role === "provider" ? "actor-1" : "actor-remy",
    participants: [
      { actorId: "actor-1", role: "provider", name: "Avery Hollis" },
      { actorId: "actor-remy", role: "homeowner", name: "Remy" },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCtx.current = PROVIDER_DM_CTX;
  mockLoadGroupContacts.mockResolvedValue([REMY_CONTACT]);
  mockEnsureGroupName.mockResolvedValue("Remy");
  mockRecordApproval.mockResolvedValue(undefined);
  mockTextConfirmation.mockResolvedValue({
    status: "sent",
    phoneE164: "+14045550101",
  });
  mockLoadFacts.mockResolvedValue({});
  mockFindUpcoming.mockResolvedValue([]);
  mockParseFacts.mockReturnValue(null);
  mockMergeFacts.mockResolvedValue(undefined);
  mockSyncBooking.mockResolvedValue({ status: "saved", bookingId: "booking-new-1", created: true, calendarVisible: true });
  mockUpsertInviteRow.mockResolvedValue(undefined);
  mockSendOutboundEmail.mockResolvedValue({
    messageId: "em-1",
    threadId: "th-1",
    status: "sent",
  });
  mockLookupCustomer.mockResolvedValue([]);
  mockFindRecentQuoteEmail.mockResolvedValue(null);
  mockLoadActiveCustomer.mockResolvedValue(null);
  mockGetProviderSnapshot.mockResolvedValue({
    state: "GA",
    businessName: "Avery's Home Services",
  });
});

describe("send_calendar_invite tool", () => {
  it("Nora Flanagan scenario: sends .ics email to collected address", async () => {
    const result = await handler(NORA_SCENARIO, null);

    expect(result).toContain("The customer was sent an invite at avery@village.example.com");
    expect(mockSendOutboundEmail).toHaveBeenCalledOnce();
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-A",
        toEmail: "avery@village.example.com",
        subject: "Invitation: Quote visit - Nora Flanagan",
        attachments: expect.arrayContaining([
          expect.objectContaining({ contentType: expect.stringContaining("text/calendar") }),
        ]),
      }),
    );
  });

  it("invites off: the job is saved and the customer gets no invite", async () => {
    mockPrefsFindUnique.mockResolvedValueOnce({ channelPolicy: { customerCommunication: { calendarInvites: false } } });
    const result = await handler(NORA_SCENARIO, null);
    expect(mockSendOutboundEmail).not.toHaveBeenCalledWith(
      expect.objectContaining({ toEmail: "avery@village.example.com" }),
    );
    expect(result).toContain("Want me to send her this one?");
  });

  it("the owner's yes to 'send her this one' sends it with invites still off", async () => {
    mockPrefsFindUnique.mockResolvedValue({ channelPolicy: { customerCommunication: { calendarInvites: false } } });
    try {
      const result = await handler({ ...NORA_SCENARIO, sendThisOne: true }, null);
      expect(mockSendOutboundEmail).toHaveBeenCalledWith(
        expect.objectContaining({ toEmail: "avery@village.example.com" }),
      );
      expect(result).not.toContain("customer_invites_off");
    } finally {
      mockPrefsFindUnique.mockResolvedValue(null);
    }
  });

  it("creates a Village booking and stores booking_id in facts", async () => {
    await handler(NORA_SCENARIO, null);

    expect(mockSyncBooking).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-A",
        title: NORA_SCENARIO.title,
        startIso: NORA_SCENARIO.startIso,
        durationMinutes: 60,
        attendeeEmails: ["avery@village.example.com"],
        existingBookingId: undefined,
      }),
    );
    expect(mockMergeFacts).toHaveBeenCalledWith(
      "conv-nora",
      expect.objectContaining({ bookingId: "booking-new-1" }),
    );
    expect(mockUpsertInviteRow).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: "booking-new-1",
        tenantId: "tenant-A",
        sequence: 0,
        status: "active",
        customerEmail: "avery@village.example.com",
        uid: expect.any(String),
      }),
    );
  });

  // The .ics only goes by email, so without this the customer's sole
  // confirmation is an email and Village has to offer texting separately.
  it("books the customer the provider is working in their 1:1, phone included", async () => {
    mockLoadActiveCustomer.mockResolvedValue({
      customerActorId: "actor-dana",
      referencedConversationId: "conv-dana",
      contactDisplayName: "Dana Brooks",
      channel: "sms",
      email: null,
      phoneE164: "+14045550199",
      summary: null,
      preferredLanguage: "en",
    });
    await handler({ startIso: "2026-06-05T09:00:00-04:00", durationMinutes: 60 }, null);
    expect(mockSyncBooking).toHaveBeenCalledWith(
      expect.objectContaining({
        customerName: "Dana Brooks",
        customerPhone: "+14045550199",
        timezone: expect.any(String),
      }),
    );
  });

  it("does not put the active customer's phone on someone else's job", async () => {
    mockLoadActiveCustomer.mockResolvedValue({
      customerActorId: "actor-dana",
      referencedConversationId: "conv-dana",
      contactDisplayName: "Dana Brooks",
      channel: "sms",
      email: "dana@example.com",
      phoneE164: "+14045550199",
      summary: null,
      preferredLanguage: "en",
    });
    await handler(
      { customerName: "Nora Flanagan", startIso: "2026-06-05T09:00:00-04:00" },
      null,
    );
    const arg = mockSyncBooking.mock.calls[0]![0] as { customerPhone?: string };
    expect(arg.customerPhone).toBeUndefined();
  });

  it("texts the customer their appointment and says so", async () => {
    const result = await handler(NORA_SCENARIO, null);

    expect(mockTextConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-A",
        bookingId: "booking-new-1",
        startIso: NORA_SCENARIO.startIso,
        timezone: "America/New_York",
        businessName: "Avery's Home Services",
      }),
    );
    expect(result).toContain("a confirmation text (queued)");
  });

  it("says plainly when there is no number to text", async () => {
    mockTextConfirmation.mockResolvedValueOnce({
      status: "skipped",
      reason: "no_customer_phone",
    });

    const result = await handler(NORA_SCENARIO, null);

    expect(result).toContain("no phone on file");
  });

  it("does not text a second time in a group, where the thread reply confirms it", async () => {
    mockCtx.current = groupCtx("provider");

    const result = await handler(
      { ...NORA_SCENARIO, attendeeEmails: ["remy@example.com"] },
      null,
    );

    expect(mockTextConfirmation).not.toHaveBeenCalled();
    expect(result).not.toContain('"channel":"sms"');
  });

  it("reuses existing booking_id instead of creating a second booking (idempotent)", async () => {
    mockLoadFacts.mockResolvedValue({ booking_id: "booking-existing" });
    mockSyncBooking.mockResolvedValue({ status: "saved", bookingId: "booking-existing", created: true, calendarVisible: true });

    await handler(NORA_SCENARIO, null);

    expect(mockSyncBooking).toHaveBeenCalledWith(
      expect.objectContaining({ existingBookingId: "booking-existing" }),
    );
    expect(mockMergeFacts).toHaveBeenCalledWith(
      "conv-nora",
      expect.objectContaining({ bookingId: "booking-existing" }),
    );
  });

  it("schedules a Village booking and emails .ics to the provider when customer has no email", async () => {
    const result = await handler(
      {
        title: NORA_SCENARIO.title,
        startIso: NORA_SCENARIO.startIso,
        durationMinutes: NORA_SCENARIO.durationMinutes,
        location: NORA_SCENARIO.location,
        customerName: "Nora Flanagan",
      },
      null,
    );

    expect(result).toMatch(/^OK: Added .* on the Village calendar/);
    expect(result).toContain("tobin@example.com");
    expect(result).toContain("no email on file for them");
    expect(mockSendOutboundEmail).toHaveBeenCalledOnce();
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        toEmail: "tobin@example.com",
        ccProviderEmail: false,
        subject: expect.stringContaining("On your calendar:"),
        attachments: expect.arrayContaining([
          expect.objectContaining({ contentType: expect.stringContaining("text/calendar") }),
        ]),
      }),
    );
    expect(mockSyncBooking).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-A",
        title: NORA_SCENARIO.title,
        attendeeEmails: [],
      }),
    );
    expect(mockUpsertInviteRow).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: "booking-new-1",
        customerEmail: "tobin@example.com",
        status: "active",
      }),
    );
  });

  it("resolves email from lookup_customer and defaults title + duration", async () => {
    mockLookupCustomer.mockResolvedValueOnce([
      {
        customerProfileId: null,
        userId: null,
        firstName: "Bryce",
        lastName: "Tran",
        phone: "+14045550101",
        email: "blake.rivers45@example.com",
        city: null,
        state: null,
        bookingsWithThisProvider: 0,
        lastBookingAt: null,
        lastInvoiceStatus: null,
        clientNote: null,
        source: "crm",
      },
    ]);

    const result = await handler(
      {
        startIso: NORA_SCENARIO.startIso,
        customerName: "Bryce Tran",
      },
      null,
    );

    expect(result).toContain("blake.rivers45@example.com");
    expect(result).toContain("Bryce Tran <> Avery's Home Services");
    expect(result).toContain("duration_defaulted_60");
    expect(mockSendOutboundEmail).toHaveBeenCalledOnce();
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        toEmail: "blake.rivers45@example.com",
        subject: "Invitation: Bryce Tran <> Avery's Home Services",
      }),
    );
  });

  it("resolves email from recent quote when lookup has no email", async () => {
    mockLookupCustomer.mockResolvedValueOnce([
      {
        customerProfileId: null,
        userId: null,
        firstName: "Bryce",
        lastName: "Tran",
        phone: "+14045550101",
        email: null,
        city: null,
        state: null,
        bookingsWithThisProvider: 0,
        lastBookingAt: null,
        lastInvoiceStatus: null,
        clientNote: null,
        source: "booking",
      },
    ]);
    mockFindRecentQuoteEmail.mockResolvedValueOnce("blake.rivers45@example.com");

    const result = await handler(
      {
        startIso: NORA_SCENARIO.startIso,
        customerName: "Bryce Tran",
        title: "Quote visit",
        durationMinutes: 90,
      },
      null,
    );

    expect(result).toContain("blake.rivers45@example.com");
    expect(result).not.toContain("duration_defaulted_60");
    expect(mockFindRecentQuoteEmail).toHaveBeenCalledWith("tenant-A", "Bryce Tran");
  });

  it("reports failure when outbound email is blocked", async () => {
    mockSendOutboundEmail.mockResolvedValueOnce({
      messageId: "",
      threadId: "",
      status: "blocked",
      reason: "no_email_endpoint",
    });

    const result = await handler(NORA_SCENARIO, null);

    // A blocked invite never blocks the job; the reply says who wasn't told.
    expect(mockSyncBooking).toHaveBeenCalled();
    expect(result).toMatch(/^OK: Added/);
    expect(result).toContain("The customer was NOT notified");
    expect(result).toContain('"status":"suppressed"');
    expect(result).toContain("no_email_endpoint");
  });

  it("coerces a single attendeeEmail string", async () => {
    const result = await handler(
      {
        title: NORA_SCENARIO.title,
        startIso: NORA_SCENARIO.startIso,
        durationMinutes: NORA_SCENARIO.durationMinutes,
        location: NORA_SCENARIO.location,
        attendeeEmail: "avery@village.example.com",
      },
      null,
    );

    expect(result).toContain("avery@village.example.com");
    expect(mockSendOutboundEmail).toHaveBeenCalledOnce();
  });

  it("puts 1pm ET in the When line, not 5pm (offset-aware startIso)", async () => {
    await handler(
      {
        title: "Remy <> Avery's Home Services",
        startIso: "2026-09-16T13:00:00-04:00",
        durationMinutes: 60,
        attendeeEmails: ["avery@village.example.com"],
      },
      null,
    );

    expect(mockSendOutboundEmail).toHaveBeenCalledOnce();
    const sent = mockSendOutboundEmail.mock.calls[0]?.[0] as
      | { bodyText?: string }
      | undefined;
    const bodyText = sent?.bodyText ?? "";
    expect(bodyText).toContain("When: Wed, Sep 16 at 1pm ET");
    expect(bodyText).not.toContain("5pm ET");
  });

  it("creates a new invite for Remy when the active invite is Bryce's", async () => {
    mockParseFacts.mockReturnValue({
      uid: "uid-bryce@village.example.com",
      sequence: 0,
      title: "Bryce Tran <> Avery's Home Services",
      startIso: "2026-09-16T12:00:00-04:00",
      durationMinutes: 60,
      attendeeEmails: ["blake.rivers45@example.com"],
      bookingId: "booking-bryce",
    });

    const result = await handler(
      {
        customerName: "Remy",
        title: "Remy <> Avery's Home Services",
        startIso: "2026-09-16T13:00:00-04:00",
        durationMinutes: 60,
        attendeeEmails: ["remy@example.com"],
      },
      null,
    );

    expect(result).not.toContain("already exists");
    expect(result).toContain("Remy");
    expect(mockSendOutboundEmail).toHaveBeenCalledOnce();
    expect(mockSyncBooking).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Remy <> Avery's Home Services",
        existingBookingId: undefined,
      }),
    );
  });
});

describe("send_calendar_invite in a customer_group", () => {
  const FRIDAY_1PM = "2026-09-18T13:00:00-04:00";

  it("books the visit and attaches the customer from the room", async () => {
    mockCtx.current = groupCtx("provider");

    const result = await handler(
      { customerName: "Remy", startIso: FRIDAY_1PM, durationMinutes: 60 },
      null,
    );

    expect(result).toContain("an invite at remy@example.com");
    expect(mockSyncBooking).toHaveBeenCalledWith(
      expect.objectContaining({
        customerName: "Remy",
        customerPhone: "+14151000001",
      }),
    );
  });

  // Remy's invite carried blake.rivers45@example.com because the attendee came
  // from a CRM name lookup instead of the participant list.
  it("ignores an attendee email that belongs to nobody in the room", async () => {
    mockCtx.current = groupCtx("provider");

    await handler(
      {
        customerName: "Remy",
        startIso: FRIDAY_1PM,
        attendeeEmails: ["blake.rivers45@example.com"],
      },
      null,
    );

    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({ toEmail: "remy@example.com" }),
    );
    expect(mockLookupCustomer).not.toHaveBeenCalled();
  });

  it("records the slot as approved so the next turn stops asking", async () => {
    mockCtx.current = groupCtx("provider");

    await handler({ customerName: "Remy", startIso: FRIDAY_1PM }, null);

    expect(mockRecordApproval).toHaveBeenCalledWith(
      "conv-remy-group",
      expect.objectContaining({
        startIso: FRIDAY_1PM,
        overrideApproved: true,
        approvedByActorId: "actor-1",
      }),
    );
  });

  it("lets the customer close out a slot the provider already approved", async () => {
    mockCtx.current = groupCtx("homeowner");
    mockLoadFacts.mockResolvedValue({
      scheduling_approval: {
        startIso: FRIDAY_1PM,
        overrideApproved: true,
        approvedAt: new Date().toISOString(),
      },
    });

    const result = await handler({ customerName: "Remy", startIso: FRIDAY_1PM }, null);

    expect(result).toContain("an invite at remy@example.com");
  });

  it("refuses a customer picking a time the provider never approved", async () => {
    mockCtx.current = groupCtx("homeowner");
    mockLoadFacts.mockResolvedValue({
      scheduling_approval: {
        startIso: FRIDAY_1PM,
        overrideApproved: true,
        approvedAt: new Date().toISOString(),
      },
    });

    const result = await handler(
      { customerName: "Remy", startIso: "2026-09-19T09:00:00-04:00" },
      null,
    );

    expect(result).toContain("only the provider can put a new time on the calendar");
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
    expect(mockSyncBooking).not.toHaveBeenCalled();
  });

  it("refuses a customer booking when no approval is on file", async () => {
    mockCtx.current = groupCtx("homeowner");

    const result = await handler({ customerName: "Remy", startIso: FRIDAY_1PM }, null);

    expect(result).toContain("only the provider can put a new time on the calendar");
    expect(mockSyncBooking).not.toHaveBeenCalled();
  });
});

// A dashboard job leaves no invite facts on the thread, so "move it to Friday"
// used to fall through to a brand-new booking next to the real one.
describe("send_calendar_invite when the customer already has a visit", () => {
  const FRIDAY_1PM = "2026-09-18T13:00:00-04:00";
  const DASHBOARD_JOB = {
    id: "booking-dashboard",
    // Stored wall-clock: Tue Sep 15, 9am provider time.
    scheduledAt: new Date("2026-09-15T09:00:00.000Z"),
    durationMinutes: 90,
    serviceLabel: "Two Maintenance Washes",
    customerName: "Remy",
    customerEmail: "remy@example.com",
    address: { line1: "12 Elm St", line2: null, city: "Decatur", state: "GA", zip: "30030" },
  };

  it("refuses to book a second visit and points at reschedule", async () => {
    mockCtx.current = groupCtx("provider");
    mockFindUpcoming.mockResolvedValue([DASHBOARD_JOB]);

    const result = await handler(
      { customerName: "Remy", startIso: FRIDAY_1PM, newEvent: true },
      null,
    );

    expect(result.startsWith("FAILED:")).toBe(true);
    expect(result).toContain("Two Maintenance Washes");
    expect(result).toContain("reschedule_calendar_invite");
    expect(result).toContain("additionalVisit");
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
    expect(mockSyncBooking).not.toHaveBeenCalled();
    // Scoped to the customer in the room, not a CRM name guess.
    expect(mockFindUpcoming).toHaveBeenCalledWith(
      "tenant-A",
      expect.objectContaining({ phones: ["+14151000001"], emails: ["remy@example.com"] }),
      expect.any(Date),
    );
  });

  it("books the extra visit when the provider explicitly wants one", async () => {
    mockCtx.current = groupCtx("provider");
    mockFindUpcoming.mockResolvedValue([DASHBOARD_JOB]);
    mockLoadFacts.mockResolvedValue({ booking_id: "booking-dashboard" });

    const result = await handler(
      { customerName: "Remy", startIso: FRIDAY_1PM, additionalVisit: true },
      null,
    );

    expect(result).toContain("an invite at remy@example.com");
    // A new booking, not an update of the job already on the thread.
    expect(mockSyncBooking).toHaveBeenCalledWith(
      expect.objectContaining({ existingBookingId: undefined, customerPhone: "+14151000001" }),
    );
  });

  it("does not book the same extra visit twice when the provider re-confirms it", async () => {
    mockCtx.current = groupCtx("provider");
    // The extra visit from the previous turn: Fri Sep 18, 1pm provider time.
    mockFindUpcoming.mockResolvedValue([
      DASHBOARD_JOB,
      { ...DASHBOARD_JOB, id: "booking-extra", scheduledAt: new Date("2026-09-18T13:00:00.000Z") },
    ]);

    const result = await handler(
      { customerName: "Remy", startIso: FRIDAY_1PM, additionalVisit: true },
      null,
    );

    expect(result.startsWith("OK:")).toBe(true);
    expect(result).toContain("already booked for that time");
    expect(result).toContain("Nothing new was added");
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
    expect(mockSyncBooking).not.toHaveBeenCalled();
  });

  it("checks the named customer in the provider's 1:1", async () => {
    mockFindUpcoming.mockResolvedValue([{ ...DASHBOARD_JOB, customerName: "Nora Flanagan" }]);

    const result = await handler({ ...NORA_SCENARIO, customerName: "Nora Flanagan" }, null);

    expect(result.startsWith("FAILED:")).toBe(true);
    expect(result).toContain("Nora Flanagan already has an upcoming visit");
    expect(mockFindUpcoming).toHaveBeenCalledWith(
      "tenant-A",
      expect.objectContaining({
        emails: ["avery@village.example.com"],
        customerName: "Nora Flanagan",
      }),
      expect.any(Date),
    );
    expect(mockSyncBooking).not.toHaveBeenCalled();
  });
});
