import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  getStorefrontPageViewSeries,
  sumStorefrontPageViews,
  utcDayDate,
} from "@/records/lib/storefront/pageviews";

const { findMany, aggregate } = vi.hoisted(() => ({
  findMany: vi.fn(),
  aggregate: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    storefrontPageViewDaily: { findMany, aggregate },
  },
}));

describe("storefront pageviews helpers", () => {
  beforeEach(() => {
    findMany.mockReset();
    aggregate.mockReset();
  });

  it("utcDayDate strips to midnight UTC", () => {
    const d = utcDayDate(new Date("2026-07-14T15:30:00.000Z"));
    expect(d.toISOString()).toBe("2026-07-14T00:00:00.000Z");
  });

  it("getStorefrontPageViewSeries fills missing days with 0", async () => {
    findMany.mockResolvedValueOnce([
      { day: new Date("2026-07-01T00:00:00.000Z"), views: 3 },
      { day: new Date("2026-07-03T00:00:00.000Z"), views: 7 },
    ]);

    const series = await getStorefrontPageViewSeries({
      providerProfileId: "p1",
      start: new Date("2026-07-01T12:00:00.000Z"),
      end: new Date("2026-07-03T18:00:00.000Z"),
    });

    expect(series).toEqual([
      { date: "2026-07-01", views: 3 },
      { date: "2026-07-02", views: 0 },
      { date: "2026-07-03", views: 7 },
    ]);
  });

  it("sumStorefrontPageViews uses exclusive end when requested", async () => {
    aggregate.mockResolvedValueOnce({ _sum: { views: 12 } });

    const total = await sumStorefrontPageViews({
      providerProfileId: "p1",
      start: new Date("2026-06-01T00:00:00.000Z"),
      end: new Date("2026-07-01T00:00:00.000Z"),
      endExclusive: true,
    });

    expect(total).toBe(12);
    expect(aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          day: {
            gte: new Date("2026-06-01T00:00:00.000Z"),
            lt: new Date("2026-07-01T00:00:00.000Z"),
          },
        }),
      }),
    );
  });
});
