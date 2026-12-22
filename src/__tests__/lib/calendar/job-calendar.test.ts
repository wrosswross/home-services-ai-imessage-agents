import { describe, expect, it, vi, beforeEach } from "vitest";

const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockSendOutboundEmail = vi.hoisted(() => vi.fn());
const mockPreferencesFindUnique = vi.hoisted(() => vi.fn());
const mockEndpointFindFirst = vi.hoisted(() => vi.fn());
const mockContextFindUnique = vi.hoisted(() => vi.fn());
const mockContextUpsert = vi.hoisted(() => vi.fn());
const mockCommunicationEnabled = vi.hoisted(() => vi.fn());
const mockUpsertInvite = vi.hoisted(() => vi.fn());
const mockGetProviderTimezone = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
    providerPreferences: { findUnique: mockPreferencesFindUnique },
    channelEndpoint: { findFirst: mockEndpointFindFirst },
    conversationContext: {
      findUnique: mockContextFindUnique,
      upsert: mockContextUpsert,
    },
  },
}));

vi.mock("@/lib/provider/customer-communication-overrides", () => ({
  isCustomerCommunicationEnabledForBooking: mockCommunicationEnabled,
}));

vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: mockSendOutboundEmail,
}));

vi.mock("@/lib/calendar/booking-invite-dispatch", () => ({
  upsertBookingCalendarInviteFromAgent: mockUpsertInvite,
}));

vi.mock("@/lib/scheduling/timezone", async () => {
  const actual = await vi.importActual<typeof import("@/lib/scheduling/timezone")>(
    "@/lib/scheduling/timezone",
  );
  return { ...actual, getProviderTimezone: mockGetProviderTimezone };
});

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  bookingCalendarDetailsSql,
  formatCalendarInviteLocation,
  sendBookingInvite,
} from "@/lib/calendar/job-calendar";

const BOOKING_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const TENANT_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const CONVERSATION_ID = "cccccccc-cccc-cccc-cccc-cccccccccccc";

function sqlText(): string {
  return bookingCalendarDetailsSql(BOOKING_ID, TENANT_ID).strings.join(" ");
}

describe("bookingCalendarDetailsSql", () => {
  it("joins Village menu and offering tables instead of a fictional services table", () => {
    const text = sqlText();
    expect(text).toContain("provider_services");
    expect(text).toContain("service_offerings");
    expect(text).toContain("service_categories");
    expect(text).toContain("custom_service_name");
    expect(text).toContain("estimated_duration_min");
    expect(text).toContain("address_line_1");
    expect(text).not.toMatch(/public\.services\b/);
    expect(text).not.toMatch(/\bservice_id\b/);
    expect(text).not.toContain("duration_minutes");
  });
});

describe("formatCalendarInviteLocation", () => {
  it("joins structured booking address parts", () => {
    expect(
      formatCalendarInviteLocation({
        service_name: "House Washing",
        scheduled_at: new Date("2026-09-16T14:00:00.000Z"),
        address_line_1: "1200 Peachtree St NE",
        address_line_2: null,
        city: "Atlanta",
        state: "GA",
        zip: "30309",
        customer_email: "karen@example.com",
        customer_first_name: "Karen",
        business_name: "QA ATL Shine",
        estimated_duration_min: 120,
      }),
    ).toBe("1200 Peachtree St NE, Atlanta, GA 30309");
  });
});

describe("sendBookingInvite", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPreferencesFindUnique.mockResolvedValue(null);
    mockCommunicationEnabled.mockResolvedValue(true);
    mockEndpointFindFirst.mockResolvedValue({
      address: "mike@mail.village.example.com",
    });
    mockGetProviderTimezone.mockResolvedValue("America/New_York");
    mockSendOutboundEmail.mockResolvedValue({ status: "sent" });
    mockContextFindUnique.mockResolvedValue({ collectedFacts: {} });
    mockContextUpsert.mockResolvedValue({});
    mockUpsertInvite.mockResolvedValue(undefined);
    mockQueryRaw.mockResolvedValue([
      {
        service_name: "House Washing",
        scheduled_at: new Date("2026-09-16T14:00:00.000Z"),
        address_line_1: "1200 Peachtree St NE",
        address_line_2: null,
        city: "Atlanta",
        state: "GA",
        zip: "30309",
        customer_email: "karen@example.com",
        customer_first_name: "Karen",
        business_name: "QA ATL Shine Exterior Cleaning",
        estimated_duration_min: 120,
      },
    ]);
  });

  it("sends an invite after loading the booking from Village tables", async () => {
    await sendBookingInvite({
      tenantId: TENANT_ID,
      conversationId: CONVERSATION_ID,
      bookingId: BOOKING_ID,
    });

    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    const sql = mockQueryRaw.mock.calls[0]?.[0] as { strings: string[] };
    expect(sql.strings.join(" ")).toContain("provider_services");
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        toEmail: "karen@example.com",
        subject: "Invitation: House Washing with QA ATL Shine Exterior Cleaning",
        trigger: "calendar_invite",
      }),
    );
    const body = String(mockSendOutboundEmail.mock.calls[0]?.[0]?.bodyText);
    expect(body).toContain("1200 Peachtree St NE, Atlanta, GA 30309");
    expect(body).toContain("Duration: 120 minutes");
  });

  it("puts the real instant in the .ics and keeps the booked clock face in copy", async () => {
    // Stored slot 14:00Z is 2:00 PM Eastern (EDT), the real instant 18:00Z.
    await sendBookingInvite({
      tenantId: TENANT_ID,
      conversationId: CONVERSATION_ID,
      bookingId: BOOKING_ID,
    });

    const send = mockSendOutboundEmail.mock.calls[0]![0] as {
      bodyText: string;
      attachments: Array<{ content: Buffer }>;
    };
    const ics = send.attachments[0]!.content.toString("utf8");
    expect(ics).toContain("DTSTART:20260916T180000Z");
    expect(ics).toContain("DTEND:20260916T200000Z");
    expect(send.bodyText).toContain("When: Wed, Sep 16 at 2pm ET");
    const facts = mockContextUpsert.mock.calls[0]![0].create.collectedFacts;
    expect(facts.calendar_invite_start_iso).toBe("2026-09-16T18:00:00.000Z");
  });
});
