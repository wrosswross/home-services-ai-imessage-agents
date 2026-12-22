import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    prospectRoutePlan: { count: vi.fn(), create: vi.fn() },
    prospectCustomer: { findMany: vi.fn(), create: vi.fn() },
    providerSignupDraft: { update: vi.fn() },
  },
}));
vi.mock("@/lib/prospect/google", () => ({
  resolveAddress: vi.fn(),
  computeDriveMatrix: vi.fn(),
  computeRoutePolyline: vi.fn(),
}));

import { prisma } from "@/lib/prisma";
import { computeDriveMatrix, computeRoutePolyline, resolveAddress } from "@/lib/prospect/google";
import { matchCustomerByLabel } from "@/lib/prospect/customer-match";
import { describeRoutePlan, planRoute, RoutePlanError } from "@/lib/prospect/route-plan";
import { townOf, withArea } from "@/lib/prospect/route-stops";

const draft = {
  id: "draft-1",
  serviceArea: "Decatur, GA",
  homeBaseAddress: "1 Home St, Decatur, GA",
  homeBaseLat: 0,
  homeBaseLng: 0,
} as never;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.prospectRoutePlan.count).mockResolvedValue(0);
  vi.mocked(prisma.prospectRoutePlan.create).mockResolvedValue({} as never);
  vi.mocked(computeRoutePolyline).mockResolvedValue("poly");
  vi.mocked(resolveAddress).mockImplementation(async (q: string) => ({
    formattedAddress: q,
    location: { lat: q.startsWith("far") ? 0.3 : 0.1, lng: 0 },
  }));
  // home 0, "near" 0.1, Dana (customer) 0.2, "far" 0.3 degrees, along one line,
  // 10 minutes of driving per 0.1 degree. Close enough to pass the distance guard.
  vi.mocked(computeDriveMatrix).mockImplementation(async (points) => {
    const pos = points.map((p) => p.lat);
    return {
      seconds: pos.map((a) => pos.map((b) => Math.round(Math.abs(a - b) * 6000))),
      meters: pos.map((a) => pos.map((b) => Math.round(Math.abs(a - b) * 100000))),
    };
  });
});

describe("planRoute", () => {
  it("orders stops, uses a known customer's address, and reports the savings", async () => {
    vi.mocked(prisma.prospectCustomer.findMany).mockResolvedValue([
      { name: "Dana Brooks", address: "412 Oak St, Decatur, GA", lat: 0.2, lng: 0, phone: "+14045550198" },
    ] as never);

    const { plan, token } = await planRoute({
      draft,
      stops: [
        { label: "far stop", address: "far away" },
        { label: "Dana" },
        { label: "near stop", address: "near by" },
      ],
      returnHome: false,
    });

    expect(plan.stops.map((s) => s.label)).toEqual(["near stop", "Dana", "far stop"]);
    expect(plan.stops[1]!.phone).toBe("+14045550198");
    expect(plan.driveSeconds).toBe(30 * 60);
    expect(plan.givenOrderDriveSeconds).toBe((30 + 10 + 10) * 60);
    expect(plan.polyline).toBe("poly");
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(resolveAddress).toHaveBeenCalledWith("far away, Decatur, GA");
    expect(describeRoutePlan(plan)).toContain("Saves 20 min");
  });

  it("refuses more than 5 stops and the daily cap", async () => {
    const six = Array.from({ length: 6 }, (_, i) => ({ label: `s${i}`, address: `a${i}` }));
    await expect(planRoute({ draft, stops: six })).rejects.toThrow(RoutePlanError);
    vi.mocked(prisma.prospectRoutePlan.count).mockResolvedValue(5);
    await expect(planRoute({ draft, stops: six.slice(0, 1) })).rejects.toThrow("most routes");
  });

  it("asks a brand-new provider for everything missing in one message", async () => {
    vi.mocked(prisma.prospectCustomer.findMany).mockResolvedValue([]);
    const newPro = {
      id: "draft-2",
      serviceArea: null,
      homeBaseAddress: null,
      homeBaseLat: null,
      homeBaseLng: null,
    } as never;

    const err = (await planRoute({
      draft: newPro,
      stops: [{ label: "Dana" }, { label: "the Hendersons" }, { label: "the church", address: "1100 Ponce" }],
    }).catch((e: Error) => e)) as Error;

    expect(err).toBeInstanceOf(RoutePlanError);
    expect(err.message).toContain("In ONE short message");
    expect(err.message).toContain("where they start the day");
    expect(err.message).toContain("the address for Dana, the Hendersons (street and town is enough)");
    expect(computeDriveMatrix).not.toHaveBeenCalled();
    // The stop they did give is remembered, so the follow-up only needs the rest.
    expect(prisma.prospectCustomer.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ draftId: "draft-2", name: "Church", source: "route" }),
    });
  });

  it("flags a stop that resolved far from home base instead of routing to it", async () => {
    vi.mocked(prisma.prospectCustomer.findMany).mockResolvedValue([]);
    vi.mocked(resolveAddress).mockResolvedValue({
      formattedAddress: "88 Ponce Pl, Savannah, GA 31401, USA",
      location: { lat: 32.08, lng: -81.09 },
    });
    const atlanta = { ...(draft as object), homeBaseLat: 33.77, homeBaseLng: -84.29 } as never;

    await expect(
      planRoute({ draft: atlanta, stops: [{ label: "Hendersons", address: "88 Ponce Pl" }] }),
    ).rejects.toThrow("the closest match was 88 Ponce Pl, Savannah, GA 31401, USA");
    expect(prisma.prospectCustomer.create).not.toHaveBeenCalled();
  });
});

describe("matchCustomerByLabel", () => {
  const customers = [
    { name: "Henderson Family" },
    { name: "Dana Brooks" },
    { name: "Dana Whitfield" },
    { name: "Maria Ortiz" },
  ];
  it("matches how people actually say names", () => {
    expect(matchCustomerByLabel("the Hendersons", customers)).toEqual({ name: "Henderson Family" });
    expect(matchCustomerByLabel("Maria", customers)).toEqual({ name: "Maria Ortiz" });
    expect(matchCustomerByLabel("Dana Brooks", customers)).toEqual({ name: "Dana Brooks" });
  });
  it("asks instead of guessing between two Danas", () => {
    expect(matchCustomerByLabel("Dana", customers)).toBe("ambiguous");
    expect(matchCustomerByLabel("the church", customers)).toBeNull();
  });
});

describe("stop address helpers", () => {
  it("adds the town only to a bare street", () => {
    expect(withArea("88 Ponce Pl", "Decatur, GA")).toBe("88 Ponce Pl, Decatur, GA");
    expect(withArea("88 Ponce Pl, Atlanta", "Decatur, GA")).toBe("88 Ponce Pl, Atlanta");
    expect(withArea("88 Ponce Pl 30030", "Decatur, GA")).toBe("88 Ponce Pl 30030");
    expect(withArea("88 Ponce Pl", null)).toBe("88 Ponce Pl");
  });
  it("reads the town from a Google address", () => {
    expect(townOf("220 W Ponce de Leon Ave, Decatur, GA 30030, USA")).toBe("Decatur, GA");
    expect(townOf(null)).toBeNull();
  });
});
