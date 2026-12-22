import { beforeEach, describe, expect, it, vi } from "vitest";

const profileFindFirst = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    providerProfile: { findFirst: profileFindFirst },
  },
}));

describe("isMinorStorefrontPublishable", () => {
  it("non-minor providers are always publishable (gate is a no-op)", async () => {
    const { isMinorStorefrontPublishable } = await import("@/records/lib/storefront/public-data");
    expect(
      isMinorStorefrontPublishable({
        isMinor: false,
        isPubliclyVisible: false,
        parentLinkStatus: null,
      }),
    ).toBe(true);
  });

  it("a minor is hidden until ParentLink approved AND isPubliclyVisible", async () => {
    const { isMinorStorefrontPublishable } = await import("@/records/lib/storefront/public-data");
    expect(
      isMinorStorefrontPublishable({
        isMinor: true,
        isPubliclyVisible: true,
        parentLinkStatus: "pending",
      }),
    ).toBe(false);
    expect(
      isMinorStorefrontPublishable({
        isMinor: true,
        isPubliclyVisible: false,
        parentLinkStatus: "approved",
      }),
    ).toBe(false);
    expect(
      isMinorStorefrontPublishable({
        isMinor: true,
        isPubliclyVisible: true,
        parentLinkStatus: null,
      }),
    ).toBe(false);
    expect(
      isMinorStorefrontPublishable({
        isMinor: true,
        isPubliclyVisible: true,
        parentLinkStatus: "approved",
      }),
    ).toBe(true);
  });
});

describe("resolvePublicProvider minor gate", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("returns null for an unapproved minor's storefront", async () => {
    profileFindFirst.mockResolvedValueOnce({
      id: "p-minor",
      slug: "kid-mows",
      isPubliclyVisible: false,
      user: { isMinor: true, parentLinkAsMinor: { status: "pending" } },
    });
    const { resolvePublicProvider } = await import("@/records/lib/storefront/public-data");
    expect(await resolvePublicProvider("kid-mows")).toBeNull();
  });

  it("resolves an approved minor's storefront once publicly visible", async () => {
    profileFindFirst.mockResolvedValueOnce({
      id: "p-minor",
      slug: "kid-mows",
      isPubliclyVisible: true,
      user: { isMinor: true, parentLinkAsMinor: { status: "approved" } },
    });
    const { resolvePublicProvider } = await import("@/records/lib/storefront/public-data");
    expect(await resolvePublicProvider("kid-mows")).toEqual({
      id: "p-minor",
      slug: "kid-mows",
    });
  });

  it("resolves a normal adult provider's storefront", async () => {
    profileFindFirst.mockResolvedValueOnce({
      id: "p-adult",
      slug: "pro-paint",
      isPubliclyVisible: false,
      user: { isMinor: false, parentLinkAsMinor: null },
    });
    const { resolvePublicProvider } = await import("@/records/lib/storefront/public-data");
    expect(await resolvePublicProvider("pro-paint")).toEqual({
      id: "p-adult",
      slug: "pro-paint",
    });
  });
});
