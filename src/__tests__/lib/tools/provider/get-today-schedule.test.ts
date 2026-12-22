import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockGetTodaysBookings = vi.hoisted(() => vi.fn());
const mockGetAssignedJobDaySchedule = vi.hoisted(() => vi.fn());
const mockGetProviderTimezone = vi.hoisted(() => vi.fn());
const mockGetCrewPayVisibility = vi.hoisted(() => vi.fn());
const mockRequireCtx = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/provider-data", () => ({
  getTodaysBookings: mockGetTodaysBookings,
  getCrewPayVisibility: mockGetCrewPayVisibility,
}));

vi.mock("@/lib/provider/crew-assigned-schedule", () => ({
  getAssignedJobDaySchedule: mockGetAssignedJobDaySchedule,
}));

vi.mock("@/lib/scheduling/timezone", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/scheduling/timezone")>();
  return {
    ...actual,
    getProviderTimezone: mockGetProviderTimezone,
  };
});

const mockLoadPaid = vi.hoisted(() =>
  vi.fn(async () => ({
    paid: new Set<string>(),
    partlyRefunded: new Set<string>(),
    refunded: new Set<string>(),
  })),
);
vi.mock("@/lib/provider/day-card", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/provider/day-card")>()),
  loadBookingPayStates: mockLoadPaid,
}));

vi.mock("@/lib/context", () => ({
  requireCtx: mockRequireCtx,
  ctxStore: { run: vi.fn((_ctx: unknown, fn: () => unknown) => fn()) },
}));

import {
  getTodaySchedule,
  shouldUseAssignedSchedule,
} from "@/lib/tools/provider/get-today-schedule";
import { getCrewRoster } from "@/lib/tools/provider/get-crew-roster";

import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

const rawHandler = (
  getTodaySchedule as { handler: (i: unknown, o: unknown) => Promise<unknown> }
).handler;
const handler = async (input: unknown, opts: unknown): Promise<string> =>
  normalizeToolHandlerResult(await rawHandler(input, opts)).text;

function providerCtx(mode = "provider_dm", role = "provider") {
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
  scheduledAt: new Date("2026-08-10T19:00:00.000Z"),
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
  mockGetTodaysBookings.mockResolvedValue([]);
  mockGetAssignedJobDaySchedule.mockResolvedValue([]);
  mockGetProviderTimezone.mockResolvedValue("America/New_York");
  mockGetCrewPayVisibility.mockResolvedValue("own_pay");
  mockRequireCtx.mockReturnValue(providerCtx());
});

describe("get_today_schedule", () => {
  it("passes tenantId from ctx to getTodaysBookings", async () => {
    await handler({}, null);
    expect(mockGetTodaysBookings).toHaveBeenCalledWith("tenant-A", expect.any(Date));
  });

  it("returns no-bookings message when list is empty", async () => {
    const result = await handler({}, null);
    expect(result).toMatch(/No bookings scheduled/);
  });

  it("formats stored booking slots as calendar wall-clock, not provider timezone", async () => {
    mockGetTodaysBookings.mockResolvedValueOnce([booking]);
    const result = await handler({}, null);
    expect(result).toMatch(/Maya/);
    expect(result).toMatch(/142 Maple Ave, Atlanta, GA 30301/);
    expect(result).toMatch(/7pm ET/i);
    expect(result).not.toMatch(/3pm/i);
    expect(result).toMatch(/maps\.apple\.com/);
    expect(result).toMatch(/\$150/);
  });

  it("does not shift a 2:30pm wall-clock job to 10:30am in Eastern time", async () => {
    mockGetTodaysBookings.mockResolvedValueOnce([
      {
        ...booking,
        scheduledAt: new Date("2026-09-05T14:30:00.000Z"),
        customerFirstName: "Sandra",
        addressLine1: "240 Laurel Circle",
        city: "Roswell",
        state: "GA",
        zip: "30076",
        serviceCategoryName: "Moving Help",
      },
    ]);
    const result = await handler({}, null);
    expect(result).toMatch(/2:30pm ET/i);
    expect(result).not.toMatch(/10:30am/i);
    expect(result).toMatch(/240 Laurel Circle, Roswell, GA 30076/);
    expect(result).toMatch(
      /https:\/\/maps\.apple\.com\/\?q=240%20Laurel%20Circle/,
    );
  });

  it("prints 2:30pm PT for a California provider, not 7:30am", async () => {
    mockGetProviderTimezone.mockResolvedValueOnce("America/Los_Angeles");
    mockGetTodaysBookings.mockResolvedValueOnce([
      {
        ...booking,
        scheduledAt: new Date("2026-09-05T14:30:00.000Z"),
        customerFirstName: "Sandra",
      },
    ]);
    const result = await handler({}, null);
    expect(result).toMatch(/2:30pm PT/i);
    expect(result).not.toMatch(/7:30am/i);
  });

  it("formats completed bookings with a [completed] status note", async () => {
    mockGetTodaysBookings.mockResolvedValueOnce([
      {
        ...booking,
        id: "b-done",
        status: "completed",
        scheduledAt: new Date("2026-08-10T13:00:00.000Z"),
        customerFirstName: "Ryan",
        serviceCategoryName: "Pressure Washing",
        quotedAmountCents: 1000,
      },
    ]);
    const result = await handler({}, null);
    expect(result).toMatch(/Ryan/);
    expect(result).toMatch(/\[completed\]/);
    expect(result).toMatch(/Pressure Washing/);
    expect(result).toMatch(/1pm/i);
  });

  it("adversarial: tenantId comes from requireCtx(), not from tool input", async () => {
    await handler({ tenantId: "evil-tenant" }, null);
    expect(mockGetTodaysBookings).toHaveBeenCalledWith("tenant-A", expect.any(Date));
  });

  it("crew_dm with own_pay omits quoted job totals (revenue)", async () => {
    mockRequireCtx.mockReturnValue(providerCtx("crew_dm", "crew"));
    mockGetCrewPayVisibility.mockResolvedValueOnce("own_pay");
    mockGetAssignedJobDaySchedule.mockResolvedValueOnce([booking]);
    const result = await handler({}, null);
    expect(mockGetCrewPayVisibility).toHaveBeenCalledWith("tenant-A");
    expect(mockGetAssignedJobDaySchedule).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "tenant-A", actorId: "actor-1" }),
    );
    expect(mockGetTodaysBookings).not.toHaveBeenCalled();
    expect(result).toMatch(/Maya/);
    expect(result).not.toMatch(/\$150/);
  });

  it("crew_dm with own_pay_and_total includes quoted job totals", async () => {
    mockRequireCtx.mockReturnValue(providerCtx("crew_dm", "crew"));
    mockGetCrewPayVisibility.mockResolvedValueOnce("own_pay_and_total");
    mockGetAssignedJobDaySchedule.mockResolvedValueOnce([booking]);
    const result = await handler({}, null);
    expect(result).toMatch(/\$150/);
  });

  it("team_group with hidden omits quoted job totals", async () => {
    mockRequireCtx.mockReturnValue(providerCtx("team_group", "crew"));
    mockGetCrewPayVisibility.mockResolvedValueOnce("hidden");
    mockGetAssignedJobDaySchedule.mockResolvedValueOnce([booking]);
    const result = await handler({}, null);
    expect(result).not.toMatch(/\$/);
  });

  it("provider in team_group uses the full tenant book, not assigned JobDays", async () => {
    mockRequireCtx.mockReturnValue(providerCtx("team_group", "provider"));
    mockGetTodaysBookings.mockResolvedValueOnce([booking]);
    const result = await handler({}, null);
    expect(mockGetTodaysBookings).toHaveBeenCalledWith("tenant-A", expect.any(Date));
    expect(mockGetAssignedJobDaySchedule).not.toHaveBeenCalled();
    expect(result).toMatch(/Maya/);
  });

  it("provider in crew_dm uses the full tenant book", async () => {
    mockRequireCtx.mockReturnValue(providerCtx("crew_dm", "provider"));
    mockGetTodaysBookings.mockResolvedValueOnce([booking]);
    await handler({}, null);
    expect(mockGetTodaysBookings).toHaveBeenCalledWith("tenant-A", expect.any(Date));
    expect(mockGetAssignedJobDaySchedule).not.toHaveBeenCalled();
  });

  it("provider in team_group still gates quoted amounts via crew pay visibility", async () => {
    mockRequireCtx.mockReturnValue(providerCtx("team_group", "provider"));
    mockGetCrewPayVisibility.mockResolvedValueOnce("own_pay");
    mockGetTodaysBookings.mockResolvedValueOnce([booking]);
    const result = await handler({}, null);
    expect(result).toMatch(/Maya/);
    expect(result).not.toMatch(/\$150/);
  });

  it("description is thread-aware, not provider-only", () => {
    expect(getTodaySchedule.description).toMatch(/what's on today/i);
    expect(getTodaySchedule.description).toMatch(/maps URL/i);
    expect(getTodaySchedule.description).toMatch(/assigned to the sender/i);
    expect(getTodaySchedule.description).toMatch(/full book/i);
    expect(getTodaySchedule.description).not.toMatch(/Call when the provider asks/i);
  });
});

describe("get_today_schedule day window (wall-clock slots)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const at = (iso: string) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(iso));
  };

  it("Pacific owner at 5am sees a 6am job on today's book", async () => {
    // Fri Oct 23 2026, 5:00am PDT.
    at("2026-10-23T12:00:00.000Z");
    mockGetProviderTimezone.mockResolvedValueOnce("America/Los_Angeles");
    mockGetTodaysBookings.mockResolvedValueOnce([
      { ...booking, scheduledAt: new Date("2026-10-23T06:00:00.000Z"), customerFirstName: "Dawn" },
    ]);
    const result = await handler({}, null);
    expect(mockGetTodaysBookings).toHaveBeenCalledWith(
      "tenant-A",
      new Date("2026-10-23T12:00:00.000Z"),
    );
    expect(result).toMatch(/^6am PT - Dawn/);
  });

  it("crew in Pacific get today's wall-clock date, 00:00Z to next 00:00Z", async () => {
    at("2026-10-23T12:00:00.000Z");
    mockRequireCtx.mockReturnValue(providerCtx("crew_dm", "crew"));
    mockGetProviderTimezone.mockResolvedValueOnce("America/Los_Angeles");
    await handler({}, null);
    expect(mockGetAssignedJobDaySchedule).toHaveBeenCalledWith(
      expect.objectContaining({
        from: new Date("2026-10-23T00:00:00.000Z"),
        to: new Date("2026-10-24T00:00:00.000Z"),
      }),
    );
  });

  it("crew at 11:30pm Friday Pacific still get Friday", async () => {
    // Sat 06:30Z = Fri 11:30pm PDT.
    at("2026-10-24T06:30:00.000Z");
    mockRequireCtx.mockReturnValue(providerCtx("team_group", "crew"));
    mockGetProviderTimezone.mockResolvedValueOnce("America/Los_Angeles");
    const result = await handler({}, null);
    expect(mockGetAssignedJobDaySchedule).toHaveBeenCalledWith(
      expect.objectContaining({
        from: new Date("2026-10-23T00:00:00.000Z"),
        to: new Date("2026-10-24T00:00:00.000Z"),
      }),
    );
    expect(result).toMatch(/Fri Oct 23/);
  });

  it("crew in Eastern keep the same date", async () => {
    // Fri Oct 23 2026, 11:30pm EDT.
    at("2026-10-24T03:30:00.000Z");
    mockRequireCtx.mockReturnValue(providerCtx("crew_dm", "crew"));
    await handler({}, null);
    expect(mockGetAssignedJobDaySchedule).toHaveBeenCalledWith(
      expect.objectContaining({
        from: new Date("2026-10-23T00:00:00.000Z"),
        to: new Date("2026-10-24T00:00:00.000Z"),
      }),
    );
  });
});

describe("shouldUseAssignedSchedule", () => {
  it("is true only for crew role in crew-facing modes", () => {
    expect(shouldUseAssignedSchedule("team_group", "crew")).toBe(true);
    expect(shouldUseAssignedSchedule("crew_dm", "crew")).toBe(true);
    expect(shouldUseAssignedSchedule("team_group", "provider")).toBe(false);
    expect(shouldUseAssignedSchedule("crew_dm", "provider")).toBe(false);
    expect(shouldUseAssignedSchedule("provider_dm", "provider")).toBe(false);
    expect(shouldUseAssignedSchedule("provider_dm", "crew")).toBe(false);
  });
});

describe("get_crew_roster description", () => {
  it("lists public.crew_members", () => {
    expect(getCrewRoster.description).toMatch(/public\.crew_members/);
    expect(getCrewRoster.description).not.toMatch(/future crew_dm/);
  });
});

describe("get_today_schedule day card", () => {
  const row = {
    id: "b1",
    status: "accepted",
    scheduledAt: new Date(Date.UTC(2026, 10, 26, 10, 30)),
    estimatedDurationMin: 60,
    customerFirstName: "Ortiz",
    customerLastName: "family",
    customerPhone: null,
    addressLine1: "88 Birch Ln",
    city: "Roswell",
    state: "GA",
    zip: "30075",
    quotedAmountCents: 28000,
    serviceCategoryName: "House wash",
  };

  beforeEach(() => {
    mockGetProviderTimezone.mockResolvedValue("America/New_York");
    mockGetCrewPayVisibility.mockResolvedValue("own_pay_and_total");
    mockGetTodaysBookings.mockResolvedValue([row]);
    mockGetAssignedJobDaySchedule.mockResolvedValue([row]);
  });

  const run = async (ctx: Record<string, string>) => {
    mockRequireCtx.mockReturnValue({ tenantId: "t1", conversationId: "c1", actorId: "a1", ...ctx });
    return normalizeToolHandlerResult(await rawHandler({}, null));
  };

  it("attaches the day card in the owner's app chat, with plain addresses", async () => {
    const owner = await run({ mode: "provider_dm", role: "provider", channel: "app" });
    expect(owner.ui).toMatchObject({ kind: "day", stops: [{ title: "Ortiz family", next: true }] });
    expect(owner.text).toContain("88 Birch Ln, Roswell, GA 30075");
    expect(owner.text).not.toMatch(/https?:\/\//);
    expect(owner.text).toContain("Directions button");
  });

  it("keeps map links and sends no card over SMS", async () => {
    const sms = await run({ mode: "provider_dm", role: "provider", channel: "sms" });
    expect(sms.ui).toBeUndefined();
    expect(sms.text).toMatch(/maps\.apple\.com/);
  });

  it("sends no card in a team group or to crew", async () => {
    expect((await run({ mode: "team_group", role: "provider", channel: "app" })).ui).toBeUndefined();
    expect((await run({ mode: "crew_dm", role: "crew", channel: "app" })).ui).toBeUndefined();
  });
});
