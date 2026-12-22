import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockGetBookingsOnDay = vi.hoisted(() => vi.fn());
const mockGetAssignedJobDaySchedule = vi.hoisted(() => vi.fn());
const mockGetProviderTimezone = vi.hoisted(() => vi.fn());
const mockRequireCtx = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

vi.mock("@/lib/provider/provider-data", () => ({
  getBookingsOnDay: mockGetBookingsOnDay,
  getCrewPayVisibility: vi.fn(),
}));

vi.mock("@/lib/provider/crew-assigned-schedule", () => ({
  getAssignedJobDaySchedule: mockGetAssignedJobDaySchedule,
}));

vi.mock("@/lib/scheduling/timezone", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/scheduling/timezone")>();
  return { ...actual, getProviderTimezone: mockGetProviderTimezone };
});

vi.mock("@/lib/context", () => ({
  requireCtx: mockRequireCtx,
  ctxStore: { run: vi.fn((_ctx: unknown, fn: () => unknown) => fn()) },
}));

import {
  buildDayRoute,
  getRoute,
  isRoutableStatus,
  MAX_ROUTE_STOPS,
} from "@/lib/tools/provider/get-route";

const handler = (
  getRoute as { handler: (i: unknown, o: unknown) => Promise<string> }
).handler;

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

function booking(overrides: Record<string, unknown> = {}) {
  return {
    id: "b1",
    status: "accepted",
    scheduledAt: new Date("2026-08-10T13:00:00.000Z"),
    estimatedDurationMin: 60,
    customerFirstName: "Maya",
    customerLastName: "Patel",
    customerPhone: "+14045550101",
    addressLine1: "142 Maple Ave",
    city: "Atlanta",
    state: "GA",
    zip: "30301",
    quotedAmountCents: 15000,
    serviceCategoryName: "Pressure washing",
    ...overrides,
  };
}

// Fri Oct 23 2026, 10am in New York.
const NOW = new Date("2026-10-23T14:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  mockGetProviderTimezone.mockResolvedValue("America/New_York");
});

afterEach(() => {
  vi.useRealTimers();
});

/** Stored slots are wall-clock digits in UTC: a 9am job is 09:00Z. */
const slot = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00.000Z`);

const windowArgs = (call: unknown[]) => ({
  from: (call[1] as Date).toISOString(),
  to: (call[2] as Date).toISOString(),
});

describe("buildDayRoute", () => {
  it("routes the jobs left in schedule order and leaves finished ones out", () => {
    const route = buildDayRoute(
      [
        booking({
          id: "late",
          customerFirstName: "Dana",
          scheduledAt: new Date("2026-08-10T18:00:00Z"),
          addressLine1: "9 Oak St",
        }),
        booking({ id: "done", customerFirstName: "Pat", status: "completed" }),
        booking({
          id: "early",
          customerFirstName: "Maya",
          scheduledAt: new Date("2026-08-10T13:00:00Z"),
        }),
      ] as never,
      "America/New_York",
    );
    expect(route.stops.map((s) => s.name)).toEqual(["Maya", "Dana"]);
    const url = new URL(route.url!);
    expect(url.origin + url.pathname).toBe("https://www.google.com/maps/dir/");
    expect(url.searchParams.get("origin")).toBeNull();
    expect(url.searchParams.get("destination")).toBe(
      "9 Oak St, Atlanta, GA 30301",
    );
    expect(url.searchParams.get("waypoints")).toBe(
      "142 Maple Ave, Atlanta, GA 30301",
    );
  });

  it("keeps stops with no street out of the link and caps the link at the Maps limit", () => {
    const many = Array.from({ length: MAX_ROUTE_STOPS + 2 }, (_, i) =>
      booking({
        id: `b${i}`,
        customerFirstName: `C${i}`,
        scheduledAt: new Date(Date.UTC(2026, 7, 10, 12 + i)),
        addressLine1: `${i + 1} Main St`,
      }),
    );
    const route = buildDayRoute(
      [
        ...many,
        booking({ id: "nostreet", customerFirstName: "Sam", addressLine1: "" }),
      ] as never,
      "America/New_York",
    );
    expect(route.stops).toHaveLength(MAX_ROUTE_STOPS);
    expect(route.overflow.map((s) => s.name)).toEqual(["C9", "C10"]);
    expect(route.missingAddress.map((s) => s.name)).toEqual(["Sam"]);
  });
});

describe("get_route", () => {
  it("gives the owner the whole book for today with the link on its own line", async () => {
    mockRequireCtx.mockReturnValue(ctx());
    mockGetBookingsOnDay.mockResolvedValue([booking()]);
    const out = await handler({}, {});
    expect(mockGetBookingsOnDay).toHaveBeenCalledWith(
      "tenant-A",
      expect.any(Date),
      expect.any(Date),
    );
    expect(mockGetAssignedJobDaySchedule).not.toHaveBeenCalled();
    expect(out).toMatch(/^Route for today, 1 stop in schedule order:/);
    expect(out).toMatch(
      /\nGoogle Maps \(starts from where you are\): https:\/\/www\.google\.com\/maps\/dir\//,
    );
  });

  it("gives crew only their assigned jobs", async () => {
    mockRequireCtx.mockReturnValue(ctx("crew_dm", "crew"));
    mockGetAssignedJobDaySchedule.mockResolvedValue([
      booking({ customerFirstName: "Lee" }),
    ]);
    const out = await handler({ day: "tomorrow" }, {});
    expect(mockGetAssignedJobDaySchedule).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "tenant-A", actorId: "actor-1" }),
    );
    expect(mockGetBookingsOnDay).not.toHaveBeenCalled();
    expect(out).toContain("Route for tomorrow (Sat Oct 24)");
    expect(out).toContain("Lee");
  });

  it("says plainly when there is nothing left to drive to", async () => {
    mockRequireCtx.mockReturnValue(ctx());
    mockGetBookingsOnDay.mockResolvedValue([
      booking({ status: "completed" }),
    ]);
    expect(await handler({}, {})).toBe("No jobs left to drive to today.");
  });

  it("routes Monday when asked by weekday or by date", async () => {
    mockRequireCtx.mockReturnValue(ctx());
    mockGetBookingsOnDay.mockResolvedValue([
      booking({ customerFirstName: "Ruth", scheduledAt: slot("2026-10-26", "09:00") }),
    ]);

    const byWeekday = await handler({ day: "Monday" }, {});
    const byDate = await handler({ date: "2026-10-26" }, {});

    for (const call of mockGetBookingsOnDay.mock.calls) {
      expect(call[0]).toBe("tenant-A");
      expect(windowArgs(call)).toEqual({
        from: "2026-10-26T00:00:00.000Z",
        to: "2026-10-27T00:00:00.000Z",
      });
    }
    expect(byWeekday).toMatch(/^Route for Mon Oct 26, 1 stop in schedule order:/);
    expect(byWeekday).toContain("9am ET Ruth");
    expect(byWeekday).toMatch(/\nGoogle Maps \(starts from where you are\): https:\/\//);
    expect(byDate).toBe(byWeekday);
  });

  it("still routes tomorrow on the provider's next calendar day", async () => {
    mockRequireCtx.mockReturnValue(ctx());
    mockGetBookingsOnDay.mockResolvedValue([booking()]);
    const out = await handler({ day: "tomorrow" }, {});
    expect(windowArgs(mockGetBookingsOnDay.mock.calls[0]!)).toEqual({
      from: "2026-10-24T00:00:00.000Z",
      to: "2026-10-25T00:00:00.000Z",
    });
    expect(out).toMatch(/^Route for tomorrow \(Sat Oct 24\), 1 stop/);
  });

  it("puts every scheduled job on a future day's route, in schedule order", async () => {
    mockRequireCtx.mockReturnValue(ctx());
    mockGetBookingsOnDay.mockResolvedValue([
      booking({ id: "b3", customerFirstName: "Cy", status: "escrow_funded", scheduledAt: slot("2026-10-26", "15:00"), addressLine1: "3 Elm St" }),
      booking({ id: "b1", customerFirstName: "Al", status: "requested", scheduledAt: slot("2026-10-26", "08:00"), addressLine1: "1 Elm St" }),
      booking({ id: "b2", customerFirstName: "Bo", status: "accepted", scheduledAt: slot("2026-10-26", "11:30"), addressLine1: "2 Elm St" }),
    ]);
    const out = await handler({ date: "2026-10-26" }, {});
    expect(out).toContain("Route for Mon Oct 26, 3 stops in schedule order:");
    expect(out).toContain("1. 8am ET Al, 1 Elm St");
    expect(out).toContain("2. 11:30am ET Bo, 2 Elm St");
    expect(out).toContain("3. 3pm ET Cy, 3 Elm St");
    expect(out).not.toContain("past");
  });

  it("says nothing is scheduled on an empty future day", async () => {
    mockRequireCtx.mockReturnValue(ctx());
    mockGetBookingsOnDay.mockResolvedValue([]);
    expect(await handler({ date: "2026-10-26" }, {})).toBe(
      "No jobs scheduled for Mon Oct 26.",
    );
  });

  it("shows what was scheduled on a past day, finished jobs included", async () => {
    mockRequireCtx.mockReturnValue(ctx());
    mockGetBookingsOnDay.mockResolvedValue([
      booking({ customerFirstName: "Pat", status: "paid_out", scheduledAt: slot("2026-10-19", "10:00") }),
    ]);
    const out = await handler({ date: "2026-10-19" }, {});
    expect(out).toContain("Route for Mon Oct 19, 1 stop in schedule order:");
    expect(out).toContain("Pat");
    expect(out).toContain("That day is past, so this is what was scheduled");
  });

  it("uses the provider's calendar day late at night, not the UTC day", async () => {
    // Fri Oct 23, 11:30pm in Los Angeles is already Sat 06:30 in UTC.
    vi.setSystemTime(new Date("2026-10-24T06:30:00.000Z"));
    mockGetProviderTimezone.mockResolvedValue("America/Los_Angeles");
    mockRequireCtx.mockReturnValue(ctx());
    mockGetBookingsOnDay.mockResolvedValue([]);

    await handler({}, {});
    await handler({ day: "tomorrow" }, {});

    expect(windowArgs(mockGetBookingsOnDay.mock.calls[0]!)).toEqual({
      from: "2026-10-23T00:00:00.000Z",
      to: "2026-10-24T00:00:00.000Z",
    });
    expect(windowArgs(mockGetBookingsOnDay.mock.calls[1]!)).toEqual({
      from: "2026-10-24T00:00:00.000Z",
      to: "2026-10-25T00:00:00.000Z",
    });
  });

  it("keeps an early Pacific job on its own day", async () => {
    // A 6am Pacific job is stored as 06:00Z. A zone-shifted window
    // (07:00Z to 07:00Z) would push it onto the previous day's route.
    mockGetProviderTimezone.mockResolvedValue("America/Los_Angeles");
    mockRequireCtx.mockReturnValue(ctx());
    mockGetBookingsOnDay.mockResolvedValue([]);
    await handler({ date: "2026-10-26" }, {});
    const { from, to } = windowArgs(mockGetBookingsOnDay.mock.calls[0]!);
    const early = slot("2026-10-26", "06:00").toISOString();
    expect(early >= from && early < to).toBe(true);
  });

  it("refuses days outside the range with a clear message and no lookup", async () => {
    mockRequireCtx.mockReturnValue(ctx());
    const ahead = await handler({ date: "2027-01-15" }, {});
    const back = await handler({ date: "2026-06-01" }, {});
    expect(ahead).toBe(
      "Routes cover up to 60 days ahead and 90 days back. Fri Jan 15 2027 is outside that, so ask for a closer day.",
    );
    expect(back).toContain("Mon Jun 1 is outside that");
    expect(mockGetBookingsOnDay).not.toHaveBeenCalled();
    expect(mockGetAssignedJobDaySchedule).not.toHaveBeenCalled();
  });

  it("asks for a real date when it cannot read one", async () => {
    mockRequireCtx.mockReturnValue(ctx());
    expect(await handler({ date: "2026-02-30" }, {})).toBe(
      '"2026-02-30" is not a date I can read. Pass date as YYYY-MM-DD (today is 2026-10-23).',
    );
    expect(await handler({ day: "someday" }, {})).toContain(
      'Could not tell which day "someday" means',
    );
    expect(mockGetBookingsOnDay).not.toHaveBeenCalled();
  });

  it("gives crew only their assigned jobs on a future date", async () => {
    mockRequireCtx.mockReturnValue(ctx("crew_dm", "crew"));
    mockGetAssignedJobDaySchedule.mockResolvedValue([
      booking({ customerFirstName: "Lee", status: "accepted", scheduledAt: slot("2026-10-26", "09:00") }),
    ]);
    const out = await handler({ day: "monday" }, {});
    expect(mockGetAssignedJobDaySchedule).toHaveBeenCalledTimes(1);
    const input = mockGetAssignedJobDaySchedule.mock.calls[0]![0] as {
      tenantId: string;
      actorId: string;
      from: Date;
      to: Date;
    };
    expect(input.tenantId).toBe("tenant-A");
    expect(input.actorId).toBe("actor-1");
    expect(input.from.toISOString()).toBe("2026-10-26T00:00:00.000Z");
    expect(input.to.toISOString()).toBe("2026-10-27T00:00:00.000Z");
    expect(mockGetBookingsOnDay).not.toHaveBeenCalled();
    expect(out).toContain("Route for Mon Oct 26, 1 stop in schedule order:");
    expect(out).toContain("Lee");
    expect(out).not.toContain("Maya");
  });

  it("gives the owner the whole book even in a team group", async () => {
    mockRequireCtx.mockReturnValue(ctx("team_group", "provider"));
    mockGetBookingsOnDay.mockResolvedValue([booking()]);
    await handler({ date: "2026-10-26" }, {});
    expect(mockGetBookingsOnDay).toHaveBeenCalledTimes(1);
    expect(mockGetAssignedJobDaySchedule).not.toHaveBeenCalled();
  });
});

describe("isRoutableStatus", () => {
  it("drops done jobs only today and never routes cancelled", () => {
    expect(isRoutableStatus("completed", "today")).toBe(false);
    expect(isRoutableStatus("accepted", "today")).toBe(true);
    expect(isRoutableStatus("completed", "past")).toBe(true);
    expect(isRoutableStatus("in_progress", "future")).toBe(true);
    expect(isRoutableStatus("cancelled", "future")).toBe(false);
    expect(isRoutableStatus("cancelled", "past")).toBe(false);
  });
});
