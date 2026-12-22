import { describe, expect, it } from "vitest";

import {
  buildSeasonRelaunch,
  findSeason,
  nextSeasonStart,
  RELAUNCH_LIST_MAX,
} from "@/records/lib/growth/relaunch";
import type { SeasonCustomerRow } from "@/records/lib/growth/relaunch-sql";

// Wall-clock "now": late October, deep in a lawn and wash business's off season.
const NOW = new Date(Date.UTC(2026, 9, 25, 15, 0));

const SUMMER = [
  { month: 4, jobs: 2 },
  { month: 5, jobs: 14 },
  { month: 6, jobs: 31 },
  { month: 7, jobs: 38 },
  { month: 8, jobs: 33 },
  { month: 9, jobs: 19 },
  { month: 10, jobs: 4 },
];

function customer(over: Partial<SeasonCustomerRow>): SeasonCustomerRow {
  return {
    id: over.id ?? "c",
    name: over.name ?? "Pat Doe",
    visits: over.visits ?? 1,
    lastAt: over.lastAt ?? new Date(Date.UTC(2026, 7, 10)),
    hasUpcoming: over.hasUpcoming ?? false,
    lastService: over.lastService ?? "Lawn Mowing",
    months: over.months ?? [8],
    hasPhone: over.hasPhone ?? true,
    paidCents: over.paidCents ?? 5000,
  };
}

describe("findSeason", () => {
  it("keeps the months with a real share of the peak and starts at the earliest", () => {
    expect(findSeason(SUMMER)).toEqual({ busy: [5, 6, 7, 8, 9], start: 5 });
  });

  it("returns null with no jobs", () => {
    expect(findSeason([])).toBeNull();
  });
});

describe("nextSeasonStart", () => {
  it("rolls to next year once this year's start has passed", () => {
    expect(nextSeasonStart(5, NOW).toISOString()).toBe("2027-05-01T00:00:00.000Z");
  });

  it("stays in this year when the start is still ahead", () => {
    expect(nextSeasonStart(11, NOW).toISOString()).toBe("2026-11-01T00:00:00.000Z");
  });
});

describe("buildSeasonRelaunch", () => {
  const base = {
    businessName: "Ridge Lawn Co",
    bookingPageUrl: "https://village.example.com/s/ridge",
    months: SUMMER,
    otherContacts: 4,
    now: NOW,
  };

  it("lists recent customers too: nobody is dropped for having booked in September", () => {
    const out = buildSeasonRelaunch({
      ...base,
      customers: [customer({ id: "sept", lastAt: new Date(Date.UTC(2026, 8, 28)) })],
    });
    expect(out.toReachOut.count).toBe(1);
    expect(out.toReachOut.customers[0]!.lastVisit).toBe("September 2026");
  });

  it("puts regulars first, then spend, and leaves out anyone already booked", () => {
    const out = buildSeasonRelaunch({
      ...base,
      customers: [
        customer({ id: "once-big", name: "Ana Ruiz", visits: 1, paidCents: 60000 }),
        customer({
          id: "weekly",
          name: "Marcus Bell",
          visits: 12,
          paidCents: 54000,
          months: [7, 5, 6],
        }),
        customer({ id: "twice", name: "Dana Fox", visits: 2, paidCents: 30000 }),
        customer({ id: "booked", name: "Lee Park", visits: 6, hasUpcoming: true }),
      ],
    });

    expect(out.toReachOut.customers.map((c) => c.id)).toEqual(["weekly", "twice", "once-big"]);
    expect(out.toReachOut.customers[0]).toMatchObject({
      firstName: "Marcus",
      visits: 12,
      spent: "$540",
      monthsBooked: ["May", "June", "July"],
      canText: true,
    });
    expect(out.alreadyBooked).toEqual({ count: 1, firstNames: ["Lee"] });
    expect(out.lastSeason).toMatchObject({
      months: ["May", "June", "July", "August", "September"],
      jobs: 141,
      customers: 4,
      repeatCustomers: 3,
    });
    expect(out.lastSeason!.busiestMonths[0]).toEqual({ month: "July", jobs: 38 });
  });

  it("times outreach six weeks before next season's first month", () => {
    const out = buildSeasonRelaunch({ ...base, customers: [customer({})] });
    expect(out.timing).toEqual({
      seasonStarts: "Saturday, May 1, 2027",
      reachOutFrom: "Saturday, March 20, 2027",
      weeksBefore: 6,
    });
  });

  it("caps the list but reports the full count", () => {
    const many = Array.from({ length: RELAUNCH_LIST_MAX + 5 }, (_, i) =>
      customer({ id: `c${i}`, visits: i + 1 }),
    );
    const out = buildSeasonRelaunch({ ...base, customers: many });
    expect(out.toReachOut.count).toBe(RELAUNCH_LIST_MAX + 5);
    expect(out.toReachOut.customers).toHaveLength(RELAUNCH_LIST_MAX);
  });

  it("has no season or timing for a business with no jobs this year", () => {
    const out = buildSeasonRelaunch({ ...base, months: [], customers: [] });
    expect(out.lastSeason).toBeNull();
    expect(out.timing).toBeNull();
    expect(out.toReachOut.count).toBe(0);
  });
});
