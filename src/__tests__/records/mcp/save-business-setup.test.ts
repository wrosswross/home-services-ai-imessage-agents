import { beforeEach, describe, expect, it, vi } from "vitest";

const profileFindUnique = vi.fn();
const profileUpdate = vi.fn();
const serviceFindMany = vi.fn();
const serviceCreate = vi.fn();
const availabilityCount = vi.fn();
const availabilityCreateMany = vi.fn();
const locationCreate = vi.fn();
const idemFindUnique = vi.fn();
const idemCreate = vi.fn();

vi.mock("@/records/lib/prisma", () => {
  const tx = {
    providerProfile: { update: (...a: unknown[]) => profileUpdate(...a) },
    providerService: { create: (...a: unknown[]) => serviceCreate(...a) },
    availability: { createMany: (...a: unknown[]) => availabilityCreateMany(...a) },
    providerServiceLocation: { create: (...a: unknown[]) => locationCreate(...a) },
  };
  return {
    prisma: {
      providerProfile: { findUnique: (...a: unknown[]) => profileFindUnique(...a) },
      providerService: { findMany: (...a: unknown[]) => serviceFindMany(...a) },
      availability: { count: (...a: unknown[]) => availabilityCount(...a) },
      mcpIdempotencyKey: {
        findUnique: (...a: unknown[]) => idemFindUnique(...a),
        create: (...a: unknown[]) => idemCreate(...a),
        update: vi.fn(),
        delete: vi.fn(),
      },
      $transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    },
  };
});
vi.mock("@/records/lib/site-url", () => ({ getSiteUrl: () => "https://village.example.com" }));

import { saveBusinessSetup, weeklyHoursError } from "@/records/lib/mcp/tools/save-business-setup";

const ctx = (scopes = ["village:read", "village:write"]) => ({
  providerProfileId: "profile-a",
  userId: "user-a",
  stytchUserId: "stytch-a",
  scopes,
  grantId: null,
  clientId: null,
});

const payload = (res: { content: { text: string }[] }) => JSON.parse(res.content[0]!.text);

const answers = {
  businessName: "Avery's Testing Services",
  about: "Radon testing for homes built after 1990.",
  services: [
    { name: "Residential radon test", basePriceCents: 10000, pricingType: "starts_at" as const },
  ],
  serviceAreaCity: "Atlanta",
  serviceAreaZips: ["30342"],
  weeklyHours: [
    { dayOfWeek: 1, start: "09:00", end: "18:30" },
    { dayOfWeek: 6, start: "08:00", end: "20:00" },
  ],
  phone: "404-555-0101",
};

describe("save_business_setup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    idemFindUnique.mockResolvedValue(null);
    serviceFindMany.mockResolvedValue([]);
    availabilityCount.mockResolvedValue(0);
  });

  it("fills an empty new account", async () => {
    profileFindUnique.mockResolvedValue({
      businessName: null,
      bio: null,
      neighborhood: null,
      externalPhone: null,
      serviceAreaZips: [],
    });
    const res = await saveBusinessSetup(ctx(), answers);
    expect(profileUpdate).toHaveBeenCalledWith({
      where: { id: "profile-a" },
      data: {
        businessName: "Avery's Testing Services",
        bio: "Radon testing for homes built after 1990.",
        neighborhood: "Atlanta",
        externalPhone: "+14045550101",
        serviceAreaZips: ["30342"],
      },
    });
    expect(serviceCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        providerProfileId: "profile-a",
        name: "Residential radon test",
        pricingType: "starts_at",
        basePriceCents: 10000,
      }),
    });
    expect(availabilityCreateMany.mock.calls[0]![0].data).toHaveLength(2);
    // The area also becomes the first town the booking page lists.
    expect(locationCreate).toHaveBeenCalledWith({
      data: { providerProfileId: "profile-a", label: "Atlanta", zip: "30342", sortOrder: 0 },
    });
    const out = payload(res);
    expect(out.skipped).toEqual([]);
    expect(out.saved).toContain("weekly hours");
  });

  it("never overwrites what the provider already set", async () => {
    profileFindUnique.mockResolvedValue({
      businessName: "Reyes Radon",
      bio: "Existing bio",
      neighborhood: "Decatur",
      externalPhone: "+14045550101",
      serviceAreaZips: ["30030"],
      _count: { serviceLocations: 1 },
    });
    serviceFindMany.mockResolvedValue([{ name: "residential radon test", sortOrder: 0 }]);
    availabilityCount.mockResolvedValue(3);

    const out = payload(await saveBusinessSetup(ctx(), answers));
    expect(profileUpdate).toHaveBeenCalledWith({
      where: { id: "profile-a" },
      data: { serviceAreaZips: ["30030", "30342"] },
    });
    expect(serviceCreate).not.toHaveBeenCalled();
    expect(availabilityCreateMany).not.toHaveBeenCalled();
    expect(locationCreate).not.toHaveBeenCalled();
    expect(out.skipped.join(" ")).toContain('business name (already set to "Reyes Radon")');
    expect(out.skipped.join(" ")).toContain("already on your menu");
    expect(out.skipped.join(" ")).toContain("already have a schedule");
  });

  it("needs edit access", async () => {
    const res = await saveBusinessSetup(ctx(["village:read"]), answers);
    expect("isError" in res && res.isError).toBe(true);
    expect(profileFindUnique).not.toHaveBeenCalled();
  });

  it("rejects a bad phone or bad hours before writing", async () => {
    const badPhone = await saveBusinessSetup(ctx(), { ...answers, phone: "12" });
    expect("isError" in badPhone && badPhone.isError).toBe(true);
    const badHours = await saveBusinessSetup(ctx(), {
      weeklyHours: [{ dayOfWeek: 1, start: "18:00", end: "09:00" }],
    });
    expect("isError" in badHours && badHours.isError).toBe(true);
    expect(profileFindUnique).not.toHaveBeenCalled();
  });

  it("flags overlapping hours and allows touching ones", () => {
    expect(
      weeklyHoursError([
        { dayOfWeek: 1, start: "09:00", end: "12:00" },
        { dayOfWeek: 1, start: "11:00", end: "14:00" },
      ]),
    ).toContain("overlap");
    expect(
      weeklyHoursError([
        { dayOfWeek: 1, start: "09:00", end: "12:00" },
        { dayOfWeek: 1, start: "12:00", end: "14:00" },
      ]),
    ).toBeNull();
  });
});
