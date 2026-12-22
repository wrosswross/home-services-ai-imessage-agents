// Coverage for resolveCustomerThreadProvider and its use in
// check_scheduling_availability (provider-owned group vs house tenant).

import { describe, it, expect, vi, beforeEach } from "vitest";

import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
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

import { resolveCustomerThreadProvider } from "@/lib/tools/homeowner/provider-link";
import { checkSchedulingAvailability } from "@/lib/tools/homeowner/check-scheduling-availability";

const PROVIDER_TENANT = "11111111-1111-4111-8111-111111111111";
const CONV_ID = "22222222-2222-4222-8222-222222222222";

function baseCtx(overrides: Partial<Ctx> = {}): Ctx {
  return {
    conversationId: CONV_ID,
    mode: "customer_group",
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

describe("resolveCustomerThreadProvider", () => {
  it("returns the linked provider profile id when set", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      { linked_provider_profile_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
    ]);

    const result = await resolveCustomerThreadProvider(baseCtx());
    expect(result).toBe("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  });

  it("falls back to ctx.tenantId on a provider-owned thread with no link", async () => {
    mockQueryRaw.mockResolvedValueOnce([{ linked_provider_profile_id: null }]);

    const result = await resolveCustomerThreadProvider(baseCtx());
    expect(result).toBe(PROVIDER_TENANT);
  });

  it("returns null on a house-tenant thread with no link", async () => {
    mockQueryRaw.mockResolvedValueOnce([{ linked_provider_profile_id: null }]);

    const result = await resolveCustomerThreadProvider(
      baseCtx({ tenantId: VILLAGE_HOUSE_TENANT_ID, mode: "homeowner_dm" }),
    );
    expect(result).toBeNull();
  });
});

describe("check_scheduling_availability provider resolution", () => {
  it("resolves the provider from ctx.tenantId in a provider-owned customer_group with no link", async () => {
    mockRequireCtx.mockReturnValue(baseCtx());
    mockQueryRaw.mockResolvedValueOnce([{ linked_provider_profile_id: null }]);

    const result = await (checkSchedulingAvailability.handler as Handler)(
      { targetDate: "2026-07-27", durationMinutes: 60, maxSlots: 3 },
      null,
    );

    expect(result).toContain("Open on Mon Jul 27");
    expect(mockGetProviderSnapshot).toHaveBeenCalledWith(PROVIDER_TENANT);
    // A concrete date asked in a group with no provider in the thread now
    // notifies the provider (shouldNotifyGroupAvailability); only vague week
    // scans, or a provider in the room, stay read-only.
    expect(mockNotifyAvailabilityInquiry).toHaveBeenCalledTimes(1);
  });

  it("loads the day's jobs with a wall-clock window, not one shifted by the zone", async () => {
    mockRequireCtx.mockReturnValue(baseCtx());
    mockQueryRaw.mockResolvedValueOnce([{ linked_provider_profile_id: null }]);
    mockGetProviderTimezone.mockResolvedValue("America/Los_Angeles");

    await (checkSchedulingAvailability.handler as Handler)(
      { targetDate: "2026-07-27", durationMinutes: 60, maxSlots: 3 },
      null,
    );

    // Stored slots are clock-face digits: Jul 27 is 00:00Z to Jul 28 00:00Z,
    // plus half a day each side for a late or early job's buffer.
    expect(mockGetBookingsInRange).toHaveBeenCalledWith(
      PROVIDER_TENANT,
      new Date("2026-07-26T12:00:00.000Z"),
      new Date("2026-07-28T12:00:00.000Z"),
    );
  });

  it("refuses on a house-tenant thread with no link", async () => {
    mockRequireCtx.mockReturnValue(
      baseCtx({ tenantId: VILLAGE_HOUSE_TENANT_ID, mode: "homeowner_dm" }),
    );
    mockQueryRaw.mockResolvedValueOnce([{ linked_provider_profile_id: null }]);

    const result = await (checkSchedulingAvailability.handler as Handler)(
      { targetDate: "2026-07-27", durationMinutes: 60, maxSlots: 3 },
      null,
    );

    expect(result).toContain("not linked to a specific provider");
    expect(mockGetProviderSnapshot).not.toHaveBeenCalled();
  });
});
