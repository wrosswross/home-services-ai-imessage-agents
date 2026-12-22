import { describe, it, expect, vi, beforeEach } from "vitest";
vi.mock("@/lib/gateway/deps", async () =>
  (await import("@/__tests__/helpers/gateway-memory")).gatewayDepsModuleMock(),
);

const mockSendOutboundEmail = vi.hoisted(() => vi.fn());
const mockGetProviderEmailInbox = vi.hoisted(() => vi.fn());
const mockGetProviderSnapshot = vi.hoisted(() => vi.fn());
const mockCalendarInvitesEnabled = vi.hoisted(() => vi.fn());

const mockInvite = vi.hoisted(() => ({
  findUnique: vi.fn(),
  upsert: vi.fn(),
  update: vi.fn(),
}));

const mockQueryRaw = vi.hoisted(() => vi.fn());

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    bookingCalendarInvite: mockInvite,
    $queryRaw: mockQueryRaw,
    providerPreferences: { findUnique: vi.fn().mockResolvedValue(null) },
  },
}));
vi.mock("@/lib/provider/customer-communication-overrides", () => ({
  isCustomerCommunicationEnabledForBooking: mockCalendarInvitesEnabled,
}));
vi.mock("@/lib/contact-links", () => ({
  getProviderEmailInbox: mockGetProviderEmailInbox,
}));
vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: mockGetProviderSnapshot,
}));
vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: mockSendOutboundEmail,
}));

import {
  dispatchBookingCreated,
  dispatchBookingRescheduled,
  dispatchBookingCancelled,
  upsertBookingCalendarInviteFromAgent,
  findAgentCalendarInviteByBookingId,
  formatBookingLocation,
  buildBookingTitle,
  type BookingLifecycleEventData,
  type BookingRescheduledEventData,
} from "@/lib/calendar/booking-invite-dispatch";

const baseEvent: BookingLifecycleEventData = {
  bookingId: "11111111-1111-1111-1111-111111111111",
  providerProfileId: "22222222-2222-2222-2222-222222222222",
  customerEmail: "homeowner@example.com",
  scheduledAt: "2026-07-01T15:00:00.000Z",
  durationMin: 90,
  address: {
    line1: "123 Main St",
    line2: null,
    city: "Austin",
    state: "TX",
    zip: "78701",
  },
  service: "Lawn Care",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGetProviderEmailInbox.mockResolvedValue(
    "mikes-lawn@mail.village.example.com",
  );
  mockGetProviderSnapshot.mockResolvedValue({
    businessName: "Mike's Lawn Care",
    state: "TX",
  });
  mockSendOutboundEmail.mockResolvedValue({
    messageId: "m1",
    threadId: "t1",
    status: "sent",
  });
  mockInvite.findUnique.mockResolvedValue(null);
  mockInvite.upsert.mockResolvedValue({});
  mockInvite.update.mockResolvedValue({});
  mockQueryRaw.mockResolvedValue([]);
  mockCalendarInvitesEnabled.mockResolvedValue(true);
});

describe("formatBookingLocation", () => {
  it("joins real address parts", () => {
    expect(formatBookingLocation(baseEvent.address)).toBe(
      "123 Main St, Austin, TX, 78701",
    );
  });
  it("drops the app's placeholder columns (— and 00000)", () => {
    expect(
      formatBookingLocation({
        line1: "—",
        line2: null,
        city: "—",
        state: "—",
        zip: "00000",
      }),
    ).toBe("");
  });
});

describe("buildBookingTitle", () => {
  it("includes the business name when present", () => {
    expect(buildBookingTitle("Lawn Care", "Mike's Lawn Care")).toBe(
      "Lawn Care with Mike's Lawn Care",
    );
  });
  it("falls back gracefully without a business name", () => {
    expect(buildBookingTitle("Lawn Care", null)).toBe("Lawn Care");
  });
});

describe("upsertBookingCalendarInviteFromAgent", () => {
  it("upserts by bookingId with active status and sentAt", async () => {
    await upsertBookingCalendarInviteFromAgent({
      bookingId: baseEvent.bookingId,
      tenantId: baseEvent.providerProfileId,
      uid: "agent-uid@mail.village.example.com",
      sequence: 0,
      customerEmail: "homeowner@example.com",
      status: "active",
    });

    expect(mockInvite.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { bookingId: baseEvent.bookingId },
        create: expect.objectContaining({
          uid: "agent-uid@mail.village.example.com",
          sequence: 0,
          status: "active",
          customerEmail: "homeowner@example.com",
          sentAt: expect.any(Date),
        }),
        update: expect.objectContaining({
          uid: "agent-uid@mail.village.example.com",
          sequence: 0,
          status: "active",
        }),
      }),
    );
  });

  it("upserts cancelled status for agent cancel path", async () => {
    await upsertBookingCalendarInviteFromAgent({
      bookingId: baseEvent.bookingId,
      tenantId: baseEvent.providerProfileId,
      uid: "agent-uid@mail.village.example.com",
      sequence: 2,
      customerEmail: "homeowner@example.com",
      status: "cancelled",
    });

    expect(mockInvite.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ status: "cancelled", sequence: 2 }),
        create: expect.objectContaining({ status: "cancelled", sequence: 2 }),
      }),
    );
  });
});

describe("findAgentCalendarInviteByBookingId", () => {
  it("maps conversation facts into invite state", async () => {
    mockQueryRaw.mockResolvedValue([
      {
        calendar_invite_uid: "facts-uid@mail.village.example.com",
        calendar_invite_sequence: 1,
        calendar_invite_cancelled: false,
        attendees: ["homeowner@example.com"],
      },
    ]);

    const found = await findAgentCalendarInviteByBookingId(baseEvent.bookingId);
    expect(found).toEqual({
      uid: "facts-uid@mail.village.example.com",
      sequence: 1,
      customerEmail: "homeowner@example.com",
      cancelled: false,
    });
  });
});

describe("dispatchBookingCreated", () => {
  it("sends a REQUEST invite and records the invite row", async () => {
    const result = await dispatchBookingCreated(baseEvent);

    expect(result).toEqual({ status: "sent", sequence: 0 });
    expect(mockSendOutboundEmail).toHaveBeenCalledOnce();
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: baseEvent.providerProfileId,
        toEmail: "homeowner@example.com",
        subject: "Invitation: Lawn Care with Mike's Lawn Care",
        trigger: "calendar_invite",
        ccProviderEmail: true,
        attachments: expect.arrayContaining([
          expect.objectContaining({
            contentType: expect.stringContaining("method=REQUEST"),
          }),
        ]),
      }),
    );
    expect(mockInvite.upsert).toHaveBeenCalledOnce();
  });

  it("writes the real instant for a wall-clock slot in the provider zone", async () => {
    // 3:00 PM wall clock for a TX (America/Chicago, CDT) provider is 20:00Z.
    await dispatchBookingCreated(baseEvent);
    const send = mockSendOutboundEmail.mock.calls[0]![0] as {
      attachments: Array<{ content: Buffer }>;
      bodyText: string;
    };
    const ics = send.attachments[0]!.content.toString("utf8");
    expect(ics).toContain("DTSTART:20260701T200000Z");
    expect(ics).toContain("DTEND:20260701T213000Z");
    // Customer copy still prints the booked clock face.
    expect(send.bodyText).toContain("3pm CT");
  });

  it("skips when the customer has no email", async () => {
    const result = await dispatchBookingCreated({
      ...baseEvent,
      customerEmail: null,
    });
    expect(result).toEqual({ status: "skipped", reason: "no_customer_email" });
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
  });

  it("skips when resolveSend blocks the calendar invite", async () => {
    mockSendOutboundEmail.mockResolvedValueOnce({
      messageId: "",
      threadId: "",
      status: "blocked",
      reason: "message_off",
    });

    const result = await dispatchBookingCreated(baseEvent);

    expect(result).toEqual({
      status: "skipped",
      reason: "message_off",
    });
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        trigger: "calendar_invite",
        messageType: "calendarInvites",
        bookingId: baseEvent.bookingId,
      }),
    );
  });

  it("skips (idempotent) when an invite was already sent", async () => {
    mockInvite.findUnique.mockResolvedValue({ uid: "u1", sentAt: new Date() });
    const result = await dispatchBookingCreated(baseEvent);
    expect(result).toEqual({ status: "skipped", reason: "already_sent" });
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
  });

  it("skips when the provider has no email inbox", async () => {
    mockGetProviderEmailInbox.mockResolvedValue(null);
    const result = await dispatchBookingCreated(baseEvent);
    expect(result).toEqual({ status: "skipped", reason: "no_email_endpoint" });
  });

  it("throws on a transient send failure so Inngest retries", async () => {
    mockSendOutboundEmail.mockResolvedValue({
      messageId: "",
      threadId: "",
      status: "failed",
      reason: "smtp",
    });
    await expect(dispatchBookingCreated(baseEvent)).rejects.toThrow(/smtp/);
    expect(mockInvite.upsert).not.toHaveBeenCalled();
  });

  it("keeps the calendar email canonical when an SMS override is present", async () => {
    const result = await dispatchBookingCreated({
      ...baseEvent,
      smsBodyOverride: "Hi Ada, your lawn visit is Monday at 9.",
    });

    expect(result).toEqual({ status: "sent", sequence: 0 });
    expect(mockSendOutboundEmail).toHaveBeenCalledOnce();
    const email = mockSendOutboundEmail.mock.calls[0]?.[0] as {
      subject: string;
      bodyText: string;
    };
    expect(email.subject).toBe("Invitation: Lawn Care with Mike's Lawn Care");
    expect(email.bodyText).toContain("Your appointment is confirmed:");
    expect(email.bodyText).toContain("When: Wed, Jul 1 at 3pm CT");
    expect(email.bodyText).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(email.bodyText).not.toContain("Hi Ada, your lawn visit is Monday at 9.");
  });

  it("does not retry a suppressed recipient", async () => {
    mockSendOutboundEmail.mockResolvedValue({
      messageId: "",
      threadId: "",
      status: "suppressed",
      reason: "unsubscribed",
    });
    const result = await dispatchBookingCreated(baseEvent);
    expect(result).toEqual({ status: "skipped", reason: "unsubscribed" });
  });
});

describe("dispatchBookingRescheduled", () => {
  const rescheduled: BookingRescheduledEventData = {
    ...baseEvent,
    scheduledAt: "2026-07-02T18:00:00.000Z",
    previousScheduledAt: baseEvent.scheduledAt,
  };

  it("sends an UPDATE with the same UID and an incremented sequence (dashboard-only)", async () => {
    mockInvite.findUnique.mockResolvedValue({
      uid: "uid-123",
      sequence: 0,
      status: "active",
      sentAt: new Date(),
    });

    const result = await dispatchBookingRescheduled(rescheduled);

    expect(result).toEqual({ status: "sent", sequence: 1 });
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: "Updated: Lawn Care with Mike's Lawn Care",
        trigger: "schedule_change",
      }),
    );
    expect(mockInvite.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { bookingId: baseEvent.bookingId },
        update: expect.objectContaining({
          uid: "uid-123",
          sequence: 1,
          status: "active",
        }),
      }),
    );
    // No facts lookup needed when the table already has a sent invite. (The
    // only raw query allowed is the provider timezone lookup.)
    const rawSql = mockQueryRaw.mock.calls.map((call) =>
      JSON.stringify(call[0]),
    );
    expect(rawSql.some((sql) => sql.includes("conversation_contexts"))).toBe(
      false,
    );
  });

  it("facts-only UID: UPDATEs same UID and upserts the table (no new create UID)", async () => {
    mockInvite.findUnique.mockResolvedValue(null);
    mockQueryRaw.mockResolvedValue([
      {
        calendar_invite_uid: "agent-facts-uid@mail.village.example.com",
        calendar_invite_sequence: 0,
        calendar_invite_cancelled: false,
        attendees: ["homeowner@example.com"],
      },
    ]);

    const result = await dispatchBookingRescheduled(rescheduled);

    expect(result).toEqual({ status: "sent", sequence: 1 });
    expect(mockSendOutboundEmail).toHaveBeenCalledOnce();
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: "Updated: Lawn Care with Mike's Lawn Care",
      }),
    );
    // Upsert reuses the agent UID; never mint a fresh invite.ics create path.
    expect(mockInvite.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          uid: "agent-facts-uid@mail.village.example.com",
          sequence: 1,
          status: "active",
        }),
        update: expect.objectContaining({
          uid: "agent-facts-uid@mail.village.example.com",
          sequence: 1,
        }),
      }),
    );
  });

  it("falls back to a fresh invite when no table row and no facts UID", async () => {
    mockInvite.findUnique.mockResolvedValue(null);
    mockQueryRaw.mockResolvedValue([]);
    const result = await dispatchBookingRescheduled(rescheduled);
    expect(result).toEqual({ status: "sent", sequence: 0 });
    expect(mockInvite.upsert).toHaveBeenCalledOnce();
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: "Invitation: Lawn Care with Mike's Lawn Care",
      }),
    );
  });
});

describe("dispatchBookingCancelled", () => {
  it("sends a CANCEL and marks the row cancelled", async () => {
    mockInvite.findUnique.mockResolvedValue({
      uid: "uid-123",
      sequence: 1,
      status: "active",
      sentAt: new Date(),
      customerEmail: "homeowner@example.com",
    });

    const result = await dispatchBookingCancelled(baseEvent);

    expect(result).toEqual({ status: "sent", sequence: 2 });
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: "Cancelled: Lawn Care with Mike's Lawn Care",
        trigger: "schedule_change",
        attachments: expect.arrayContaining([
          expect.objectContaining({
            contentType: expect.stringContaining("method=CANCEL"),
          }),
        ]),
      }),
    );
    expect(mockInvite.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ status: "cancelled", sequence: 2 }),
      }),
    );
  });

  it("facts-only UID: cancels with same UID and upserts the table", async () => {
    mockInvite.findUnique.mockResolvedValue(null);
    mockQueryRaw.mockResolvedValue([
      {
        calendar_invite_uid: "agent-facts-uid@mail.village.example.com",
        calendar_invite_sequence: 1,
        calendar_invite_cancelled: false,
        attendees: ["homeowner@example.com"],
      },
    ]);

    const result = await dispatchBookingCancelled(baseEvent);

    expect(result).toEqual({ status: "sent", sequence: 2 });
    expect(mockInvite.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          uid: "agent-facts-uid@mail.village.example.com",
          sequence: 2,
          status: "cancelled",
        }),
      }),
    );
  });

  it("skips when there is no prior invite to cancel", async () => {
    mockInvite.findUnique.mockResolvedValue(null);
    mockQueryRaw.mockResolvedValue([]);
    const result = await dispatchBookingCancelled(baseEvent);
    expect(result).toEqual({
      status: "skipped",
      reason: "no_invite_to_cancel",
    });
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
  });

  it("skips when already cancelled", async () => {
    mockInvite.findUnique.mockResolvedValue({
      uid: "u",
      sequence: 2,
      status: "cancelled",
      sentAt: new Date(),
      customerEmail: "h@e.example.com",
    });
    const result = await dispatchBookingCancelled(baseEvent);
    expect(result).toEqual({ status: "skipped", reason: "already_cancelled" });
  });
});
