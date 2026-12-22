import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetUpcomingBookings = vi.hoisted(() => vi.fn());
const mockGetAssignedJobDaySchedule = vi.hoisted(() => vi.fn());
const mockRequireCtx = vi.hoisted(() => vi.fn());
const mockLoadProviderPreferredLanguage = vi.hoisted(() => vi.fn());
const mockGetProviderTimezone = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/provider-data", () => ({
  getUpcomingBookings: mockGetUpcomingBookings,
}));

vi.mock("@/lib/provider/crew-assigned-schedule", () => ({
  getAssignedJobDaySchedule: mockGetAssignedJobDaySchedule,
}));

vi.mock("@/lib/locale/preferred-language", () => ({
  loadProviderPreferredLanguage: mockLoadProviderPreferredLanguage,
}));

vi.mock("@/lib/scheduling/timezone", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/scheduling/timezone")>();
  return {
    ...actual,
    getProviderTimezone: mockGetProviderTimezone,
  };
});

vi.mock("@/lib/context", () => ({
  requireCtx: mockRequireCtx,
  ctxStore: { run: vi.fn((_ctx: unknown, fn: () => unknown) => fn()) },
}));

import { getUpcomingBookings } from "@/lib/tools/provider/get-upcoming-bookings";
import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

const rawHandler = (
  getUpcomingBookings as { handler: (i: { days: number }, o: unknown) => Promise<unknown> }
).handler;
const handler = async (...args: Parameters<typeof rawHandler>): Promise<string> =>
  normalizeToolHandlerResult(await rawHandler(...args)).text;

function ctx(mode = "provider_dm", role = "provider") {
  return {
    tenantId: "tenant-A",
    conversationId: "conv-1",
    mode,
    channel: "sms",
    actorId: "actor-1",
    role,
    participants: [],
    scopedToProviderProfileId: null,
  };
}

const booking = {
  id: "b1",
  status: "accepted",
  scheduledAt: new Date("2026-08-11T19:00:00.000Z"),
  estimatedDurationMin: 60,
  customerFirstName: "Maya",
  customerLastName: "Patel",
  customerPhone: "+14045550101",
  addressLine1: "142 Maple Ave",
  city: "Atlanta",
  state: "GA",
  zip: "30301",
  quotedAmountCents: 15000,
  serviceCategoryName: "Plumbing",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGetUpcomingBookings.mockResolvedValue([]);
  mockGetAssignedJobDaySchedule.mockResolvedValue([]);
  mockLoadProviderPreferredLanguage.mockResolvedValue("en");
  mockGetProviderTimezone.mockResolvedValue("America/New_York");
  mockRequireCtx.mockReturnValue(ctx());
});

describe("get_upcoming_bookings", () => {
  it("provider_dm uses the full tenant book", async () => {
    await handler({ days: 7 }, null);
    expect(mockGetUpcomingBookings).toHaveBeenCalledWith(
      "tenant-A",
      expect.any(Date),
      7,
      expect.any(String),
    );
    expect(mockGetAssignedJobDaySchedule).not.toHaveBeenCalled();
  });

  it("crew in team_group uses assigned JobDays", async () => {
    mockRequireCtx.mockReturnValue(ctx("team_group", "crew"));
    mockGetAssignedJobDaySchedule.mockResolvedValueOnce([booking]);
    const result = await handler({ days: 7 }, null);
    expect(mockGetAssignedJobDaySchedule).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "tenant-A", actorId: "actor-1" }),
    );
    expect(mockGetUpcomingBookings).not.toHaveBeenCalled();
    expect(result).toMatch(/Maya/);
  });

  it("provider in team_group uses the full tenant book", async () => {
    mockRequireCtx.mockReturnValue(ctx("team_group", "provider"));
    mockGetUpcomingBookings.mockResolvedValueOnce([booking]);
    const result = await handler({ days: 7 }, null);
    expect(mockGetUpcomingBookings).toHaveBeenCalledWith(
      "tenant-A",
      expect.any(Date),
      7,
      expect.any(String),
    );
    expect(mockGetAssignedJobDaySchedule).not.toHaveBeenCalled();
    expect(result).toMatch(/Maya/);
  });

  it("crew in crew_dm uses assigned JobDays", async () => {
    mockRequireCtx.mockReturnValue(ctx("crew_dm", "crew"));
    await handler({ days: 3 }, null);
    expect(mockGetAssignedJobDaySchedule).toHaveBeenCalled();
    expect(mockGetUpcomingBookings).not.toHaveBeenCalled();
  });

  it("description is thread-aware, not provider-only", () => {
    expect(getUpcomingBookings.description).toMatch(
      /someone in this thread asks what is on today \/ upcoming/i,
    );
    expect(getUpcomingBookings.description).toMatch(/assigned to the sender/i);
    expect(getUpcomingBookings.description).toMatch(/full book/i);
    expect(getUpcomingBookings.description).not.toMatch(
      /Use when the provider asks/i,
    );
  });
});
