import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSendCancel = vi.hoisted(() => vi.fn());
const mockMergeFacts = vi.hoisted(() => vi.fn());
const mockLoadFacts = vi.hoisted(() => vi.fn());
const mockTransition = vi.hoisted(() => vi.fn());
const mockUpsertInviteRow = vi.hoisted(() => vi.fn());

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-nora",
    mode: "provider_dm",
    channel: "sms",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    channelEndpoint: {
      findFirst: vi.fn().mockResolvedValue({
        address: "jobs@patel-plumbing.village.agentmail.to",
      }),
    },
  },
}));
vi.mock("@/lib/calendar/calendar-outbound", () => ({
  sendCalendarCancelEmail: mockSendCancel,
}));
vi.mock("@/lib/calendar/notify-schedule-change", () => ({
  notifyScheduleChange: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock("@/lib/provider/public-write", () => ({
  transitionBookingStatus: mockTransition,
}));
vi.mock("@/lib/calendar/booking-invite-dispatch", () => ({
  upsertBookingCalendarInviteFromAgent: mockUpsertInviteRow,
}));
vi.mock("@/lib/calendar/calendar-facts", () => ({
  loadCollectedFacts: mockLoadFacts,
  mergeCollectedFacts: mockMergeFacts,
  parseCalendarFacts: vi.fn((facts: Record<string, unknown> | null) => {
    if (!facts?.calendar_invite_uid) return null;
    return {
      uid: facts.calendar_invite_uid,
      sequence: facts.calendar_invite_sequence ?? 0,
      title: facts.calendar_invite_title,
      attendeeEmails: facts.calendar_invite_attendees,
      bookingId: typeof facts.booking_id === "string" ? facts.booking_id : undefined,
    };
  }),
}));

import { buildCalendarCancel } from "@/lib/calendar/ics";
import { cancelCalendarInvite } from "@/lib/tools/provider/cancel-calendar-invite";

const handler = (
  cancelCalendarInvite as { handler: (i: unknown, o: unknown) => Promise<string> }
).handler;

beforeEach(() => {
  vi.clearAllMocks();
  mockLoadFacts.mockResolvedValue({
    calendar_invite_uid: "uid-123@mail.village.example.com",
    calendar_invite_sequence: 0,
    calendar_invite_title: "Quote visit - Nora",
    calendar_invite_attendees: ["avery@village.example.com"],
    booking_id: "booking-nora",
  });
  mockSendCancel.mockResolvedValue({ ok: true });
  mockTransition.mockResolvedValue({
    newStatus: "cancelled",
    customerFirstName: "Nora",
    customerPhone: null,
  });
  mockUpsertInviteRow.mockResolvedValue(undefined);
});

describe("cancel_calendar_invite", () => {
  it("sends METHOD:CANCEL with incremented sequence", async () => {
    const result = await handler({ eventLabel: "Quote visit - Nora" }, null);

    expect(result).toContain("Cancelled");
    expect(mockSendCancel).toHaveBeenCalledWith(
      expect.objectContaining({
        uid: "uid-123@mail.village.example.com",
        sequence: 1,
      }),
    );

    const ics = buildCalendarCancel({
      uid: "uid-123@mail.village.example.com",
      sequence: 1,
      organizerEmail: "jobs@test.village.agentmail.to",
      attendees: ["avery@village.example.com"],
    });
    expect(ics).toContain("METHOD:CANCEL");
    expect(ics).toContain("SEQUENCE:1");
  });

  it("cancels the linked Village booking via job_cancel", async () => {
    await handler({ eventLabel: "Quote visit - Nora" }, null);

    expect(mockTransition).toHaveBeenCalledWith(
      "tenant-A",
      "booking-nora",
      "job_cancel",
    );
    expect(mockUpsertInviteRow).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: "booking-nora",
        uid: "uid-123@mail.village.example.com",
        sequence: 1,
        status: "cancelled",
      }),
    );
  });
});
