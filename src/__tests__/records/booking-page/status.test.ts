import { beforeEach, describe, expect, it, vi } from "vitest";

const profileFindUnique = vi.fn();
const serviceCount = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    providerProfile: { findUnique: (...a: unknown[]) => profileFindUnique(...a) },
    providerService: { count: (...a: unknown[]) => serviceCount(...a) },
  },
}));
vi.mock("@/records/lib/site-url", () => ({ getSiteUrl: () => "https://village.example.com" }));

import { getBookingPageStatus } from "@/records/lib/booking-page/status";

const PROFILE = "11111111-1111-4111-8111-111111111111";

const empty = {
  slug: "ace-wash",
  storefrontEnabled: false,
  profilePhotoUrl: null,
  storefrontHeadline: null,
  storefrontDescription: null,
  bio: "We wash houses.",
  neighborhood: "Decatur",
  serviceAreaZips: [],
  serviceLocations: [],
  _count: { availability: 0, providerServices: 0 },
};

beforeEach(() => {
  vi.clearAllMocks();
  serviceCount.mockResolvedValue(0);
});

describe("getBookingPageStatus", () => {
  it("lists every missing item for a new page", async () => {
    profileFindUnique.mockResolvedValue(empty);
    serviceCount.mockResolvedValue(2);
    const status = await getBookingPageStatus(PROFILE);
    expect(status?.bookingPageUrl).toBe("https://village.example.com/s/ace-wash");
    expect(status?.missing).toEqual([
      "logo",
      "services",
      "area",
      "hours",
      "headline",
      "description",
    ]);
    const byItem = Object.fromEntries(status!.items.map((i) => [i.item, i.detail]));
    expect(byItem.services).toBe("2 services with no price yet");
    // The area label alone never shows on the page, so it is still missing.
    expect(byItem.area).toContain("no towns or ZIPs show on the page");
    expect(byItem.description).toContain("short bio");
    expect(profileFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: PROFILE } }),
    );
  });

  it("reports a finished page", async () => {
    profileFindUnique.mockResolvedValue({
      ...empty,
      profilePhotoUrl:
        "https://x.supabase.co/storage/v1/object/sign/profile-photos/u/1.png?token=t",
      storefrontHeadline: "Clean driveways",
      storefrontDescription: "Family run.",
      serviceLocations: [{ label: "Decatur" }],
      serviceAreaZips: ["30030"],
      _count: { availability: 5, providerServices: 3 },
    });
    const status = await getBookingPageStatus(PROFILE);
    expect(status?.missing).toEqual([]);
    expect(status?.items.find((i) => i.item === "area")?.detail).toBe("Decatur; ZIPs 30030");
    expect(status?.items.find((i) => i.item === "services")?.detail).toBe("3 services with prices");
  });

  it("returns null for an unknown profile", async () => {
    profileFindUnique.mockResolvedValue(null);
    expect(await getBookingPageStatus(PROFILE)).toBeNull();
  });
});
