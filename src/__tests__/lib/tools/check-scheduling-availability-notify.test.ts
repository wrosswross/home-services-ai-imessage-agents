// check_scheduling_availability notifies on homeowner_dm always.
// In customer_group, a concrete day/time notifies Inbox; a vague week scan stays silent.

import { describe, it, expect, vi, beforeEach } from "vitest";

import type { Ctx } from "@/lib/resolver";

const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockRequireCtx = vi.hoisted(() => vi.fn());
const mockGetProviderSnapshot = vi.hoisted(() => vi.fn());
const mockGetRecurringAvailability = vi.hoisted(() => vi.fn());
const mockGetBookingsInRange = vi.hoisted(() => vi.fn());
const mockNotifyAvailabilityInquiry = vi.hoisted(() => vi.fn());
const mockGetProviderTimezone = vi.hoisted(() => vi.fn());
const mockFindOpenSlotsOnDay = vi.hoisted(() => vi.fn());
const mockFormatDayLabel = vi.hoisted(() => vi.fn());
const mockLocalDateTimeToIso = vi.hoisted(() => vi.fn());
const mockResolveRelativeDate = vi.hoisted(() => vi.fn());
const mockResolveWeekDays = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: { $queryRaw: mockQueryRaw },
}));

vi.mock("@/lib/context", () => ({
  requireCtx: mockRequireCtx,
}));

vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: mockGetProviderSnapshot,
  getRecurringAvailability: mockGetRecurringAvailability,
  getBookingsInRange: mockGetBookingsInRange,
}));

vi.mock("@/lib/inbox/notify-availability-inquiry", () => ({
  notifyAvailabilityInquiry: mockNotifyAvailabilityInquiry,
}));

vi.mock("@/lib/scheduling/timezone", () => ({
  getProviderTimezone: mockGetProviderTimezone,
}));

vi.mock("@/lib/scheduling/find-open-slots", () => ({
  findOpenSlotsOnDay: mockFindOpenSlotsOnDay,
  formatDayLabel: mockFormatDayLabel,
  localDateTimeToIso: mockLocalDateTimeToIso,
}));

vi.mock("@/lib/scheduling/resolve-relative-date", () => ({
  resolveRelativeDate: mockResolveRelativeDate,
  resolveWeekDays: mockResolveWeekDays,
  formatAmbiguousOptions: vi.fn(),
}));

import { checkSchedulingAvailability } from "@/lib/tools/homeowner/check-scheduling-availability";

const PROVIDER_TENANT = "11111111-1111-4111-8111-111111111111";
const CONV_ID = "22222222-2222-4222-8222-222222222222";

function baseCtx(overrides: Partial<Ctx> = {}): Ctx {
  return {
    conversationId: CONV_ID,
    mode: "homeowner_dm",
    channel: "sms",
    tenantId: PROVIDER_TENANT,
    actorId: "33333333-3333-4333-8333-333333333333",
    role: "homeowner",
    participants: [],
    scopedToProviderProfileId: null,
    ...overrides,
  };
}

type Handler = (input: unknown, opts: unknown) => Promise<string>;

beforeEach(() => {
  vi.clearAllMocks();
  mockQueryRaw.mockResolvedValue([{ linked_provider_profile_id: PROVIDER_TENANT }]);
  mockGetProviderTimezone.mockResolvedValue("America/New_York");
  mockGetProviderSnapshot.mockResolvedValue({ state: "GA" });
  mockGetRecurringAvailability.mockResolvedValue([]);
  mockGetBookingsInRange.mockResolvedValue([]);
  mockFindOpenSlotsOnDay.mockReturnValue([
    { label: "1:00 PM", startIso: "2026-07-27T17:00:00.000Z" },
  ]);
  mockFormatDayLabel.mockReturnValue("Mon Jul 27");
  mockLocalDateTimeToIso.mockReturnValue("2026-07-27T04:00:00.000Z");
  mockResolveWeekDays.mockReturnValue({ ok: false });
  mockResolveRelativeDate.mockReturnValue({ ok: true, dateIso: "2026-07-27" });
  mockNotifyAvailabilityInquiry.mockResolvedValue({
    ok: true,
    smsSent: true,
    taskCreated: true,
  });
});

describe("check_scheduling_availability notify split", () => {
  it("notifies Inbox/SMS in customer_group when they named a day", async () => {
    mockRequireCtx.mockReturnValue(baseCtx({ mode: "customer_group" }));

    const result = await (checkSchedulingAvailability.handler as Handler)(
      { targetDate: "2026-07-27", durationMinutes: 60, maxSlots: 3 },
      null,
    );

    expect(result).toContain("Open on Mon Jul 27");
    expect(result).toContain("provider has been notified");
    expect(result).not.toContain("read-only");
    expect(mockNotifyAvailabilityInquiry).toHaveBeenCalledWith(
      expect.objectContaining({ providerProfileId: PROVIDER_TENANT }),
    );
  });

  it("stays read-only in customer_group with a provider present even on a concrete ask", async () => {
    mockRequireCtx.mockReturnValue(
      baseCtx({
        mode: "customer_group",
        participants: [
          { actorId: "actor-owner", role: "provider", name: "Avery" },
          { actorId: "actor-remy", role: "homeowner", name: "Remy" },
        ],
      }),
    );

    const result = await (checkSchedulingAvailability.handler as Handler)(
      {
        targetDate: "next Tuesday",
        inquiryNote: "Home cleaning requested for Tuesday afternoon",
        durationMinutes: 60,
        maxSlots: 3,
      },
      null,
    );

    expect(mockNotifyAvailabilityInquiry).not.toHaveBeenCalled();
    expect(result).not.toContain("Provider notified");
    expect(result).toContain("read-only and does not text anyone");
    // The group can book what the provider picks instead of handing it back.
    expect(result).toContain("send_calendar_invite");
    expect(result).toContain("Do not hand the booking back to them as a task.");
  });

  it("stays read-only in customer_group on a vague week scan", async () => {
    mockRequireCtx.mockReturnValue(baseCtx({ mode: "customer_group" }));
    mockResolveWeekDays.mockReturnValueOnce({
      ok: true,
      days: ["2026-07-27", "2026-07-28"],
    });

    const result = await (checkSchedulingAvailability.handler as Handler)(
      { targetDate: "next week", durationMinutes: 60, maxSlots: 3 },
      null,
    );

    expect(result).toContain("read-only");
    expect(mockNotifyAvailabilityInquiry).not.toHaveBeenCalled();
  });

  it("notifies Inbox/SMS when ctx.mode is homeowner_dm", async () => {
    mockRequireCtx.mockReturnValue(baseCtx({ mode: "homeowner_dm" }));

    const result = await (checkSchedulingAvailability.handler as Handler)(
      { targetDate: "2026-07-27", durationMinutes: 60, maxSlots: 3 },
      null,
    );

    expect(result).toContain("Open on Mon Jul 27");
    expect(result).toContain("provider has been notified");
    expect(mockNotifyAvailabilityInquiry).toHaveBeenCalledWith(
      expect.objectContaining({ providerProfileId: PROVIDER_TENANT }),
    );
  });
});
