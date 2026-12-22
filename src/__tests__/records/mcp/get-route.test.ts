import { beforeEach, describe, expect, it, vi } from "vitest";

const bookingFindMany = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: { booking: { findMany: (...a: unknown[]) => bookingFindMany(...a) } },
}));

import { getRoute, MCP_ROUTE_MAX_STOPS } from "@/records/lib/mcp/tools/get-route";

const ctx = {
  providerProfileId: "profile-a",
  userId: "user-a",
  stytchUserId: "stytch-a",
  scopes: ["village:read"],
  grantId: "grant-a",
  clientId: "client-a",
  timezone: "America/New_York",
} as never;

function row(i: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `job-${i}`,
    status: "accepted",
    // Wall-clock digits stored as UTC: 9am local on Oct 22.
    scheduledAt: new Date(Date.UTC(2026, 9, 22, 9 + i)),
    customerName: `Customer ${i}`,
    addressLine1: `${i + 1} Main St`,
    city: "Decatur",
    state: "GA",
    zip: "30030",
    latitude: 0,
    longitude: 0,
    customerProfile: null,
    conversation: null,
    ...overrides,
  };
}

function payload(result: { content: Array<{ text?: string }> }) {
  return JSON.parse(result.content[0]?.text ?? "{}") as {
    summary: string;
    googleMapsUrl: string | null;
    stops: Array<{ jobId: string; customerName: string; address: string; quoteVisit: boolean }>;
    notInLink: string[];
  };
}

describe("get_route", () => {
  beforeEach(() => vi.clearAllMocks());

  it("asks only for this provider's unfinished jobs and quote visits on that local day", async () => {
    bookingFindMany.mockResolvedValue([]);
    await getRoute(ctx, { date: "2026-10-22" });
    const where = bookingFindMany.mock.calls[0]![0].where;
    expect(where.providerProfileId).toBe("profile-a");
    expect(where.scheduledAt).toEqual({
      gte: new Date("2026-10-22T00:00:00.000Z"),
      lt: new Date("2026-10-23T00:00:00.000Z"),
    });
    expect(where.status.in).toEqual([
      "quote",
      "requested",
      "accepted",
      "escrow_funded",
      "in_progress",
    ]);
    expect(where.status.in).not.toContain("completed");
    expect(where.status.in).not.toContain("cancelled");
    expect(bookingFindMany.mock.calls[0]![0].orderBy).toEqual({ scheduledAt: "asc" });
  });

  it("returns one Google Maps link in schedule order, using addresses when coordinates are placeholders", async () => {
    bookingFindMany.mockResolvedValue([row(0), row(1, { latitude: 33.77, longitude: -84.29 })]);
    const out = payload(await getRoute(ctx, { date: "2026-10-22" }));
    const url = new URL(out.googleMapsUrl!);
    expect(url.origin + url.pathname).toBe("https://www.google.com/maps/dir/");
    expect(url.searchParams.get("waypoints")).toBe("1 Main St, Decatur, GA, 30030");
    expect(url.searchParams.get("destination")).toBe("33.77,-84.29");
    expect(out.stops.map((s) => s.jobId)).toEqual(["job-0", "job-1"]);
  });

  it("routes a quote visit as a stop and marks it", async () => {
    bookingFindMany.mockResolvedValue([
      row(0),
      row(1, { status: "quote", customerName: "Estimate Lady" }),
    ]);
    const out = payload(await getRoute(ctx, { date: "2026-10-22" }));
    expect(out.stops.map((s) => [s.jobId, s.quoteVisit])).toEqual([
      ["job-0", false],
      ["job-1", true],
    ]);
    expect(out.stops[1]!.customerName).toBe("Estimate Lady");
    const url = new URL(out.googleMapsUrl!);
    expect(url.searchParams.get("destination")).toBe("2 Main St, Decatur, GA, 30030");
    expect(out.summary).toContain("1 stop is a quote visit");
    expect(out.summary).toContain("(quote visit)");
  });

  it("labels quote visits that do not fit in the link", async () => {
    bookingFindMany.mockResolvedValue(
      Array.from({ length: MCP_ROUTE_MAX_STOPS + 1 }, (_, i) =>
        row(i, i === MCP_ROUTE_MAX_STOPS ? { status: "quote" } : {}),
      ),
    );
    const out = payload(await getRoute(ctx, { date: "2026-10-22" }));
    expect(out.notInLink).toHaveLength(1);
    expect(out.notInLink[0]).toMatch(/Customer 10 \(quote visit\)$/);
    expect(out.summary).not.toContain("stop is a quote visit");
  });

  it("caps the link at the Maps stop limit and names the rest", async () => {
    bookingFindMany.mockResolvedValue(
      Array.from({ length: MCP_ROUTE_MAX_STOPS + 2 }, (_, i) => row(i)),
    );
    const out = payload(await getRoute(ctx, { date: "2026-10-22" }));
    expect(out.stops).toHaveLength(MCP_ROUTE_MAX_STOPS);
    expect(out.notInLink).toHaveLength(2);
    expect(out.summary).toContain("not in the link");
  });

  it("says plainly when there is nothing to route", async () => {
    bookingFindMany.mockResolvedValue([]);
    const out = payload(await getRoute(ctx, { date: "2026-10-22" }));
    expect(out.googleMapsUrl).toBeNull();
    expect(out.summary).toBe("No jobs left to drive to on 2026-10-22.");
  });
});
