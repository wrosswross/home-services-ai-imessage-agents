import { beforeEach, describe, expect, it, vi } from "vitest";
import { LISTED_CUSTOMER_WHERE } from "@/records/lib/customers/lead-only";

const profileFindUnique = vi.fn();
const bookingCount = vi.fn();
const bookingFindMany = vi.fn();
const leadCount = vi.fn();
const reviewRequestCount = vi.fn();
const reviewRequestFindMany = vi.fn();
const reviewCount = vi.fn();
const googleReviewCount = vi.fn();
const serviceCount = vi.fn();
const serviceFindMany = vi.fn();
const packageFindMany = vi.fn();
const availabilityCount = vi.fn();
const locationCount = vi.fn();
const portfolioCount = vi.fn();
const customerFindMany = vi.fn();
const invoiceGroupBy = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    providerProfile: { findUnique: (...a: unknown[]) => profileFindUnique(...a) },
    booking: {
      count: (...a: unknown[]) => bookingCount(...a),
      findMany: (...a: unknown[]) => bookingFindMany(...a),
    },
    lead: { count: (...a: unknown[]) => leadCount(...a) },
    reviewRequest: {
      count: (...a: unknown[]) => reviewRequestCount(...a),
      findMany: (...a: unknown[]) => reviewRequestFindMany(...a),
    },
    review: { count: (...a: unknown[]) => reviewCount(...a) },
    googleReview: { count: (...a: unknown[]) => googleReviewCount(...a) },
    providerService: {
      count: (...a: unknown[]) => serviceCount(...a),
      findMany: (...a: unknown[]) => serviceFindMany(...a),
    },
    servicePackage: { findMany: (...a: unknown[]) => packageFindMany(...a) },
    availability: { count: (...a: unknown[]) => availabilityCount(...a) },
    providerServiceLocation: { count: (...a: unknown[]) => locationCount(...a) },
    portfolioProject: { count: (...a: unknown[]) => portfolioCount(...a) },
    customer: { findMany: (...a: unknown[]) => customerFindMany(...a) },
    invoice: { groupBy: (...a: unknown[]) => invoiceGroupBy(...a) },
  },
}));

const sumViews = vi.fn();
vi.mock("@/records/lib/storefront/pageviews", () => ({
  sumStorefrontPageViews: (...a: unknown[]) => sumViews(...a),
}));
const quizPath = vi.fn();
vi.mock("@/records/lib/quote-quiz/server", () => ({
  findPublishedQuoteQuizPath: (...a: unknown[]) => quizPath(...a),
}));
const getPublicReviews = vi.fn();
const getPublicPortfolio = vi.fn();
const getPublicServiceLocations = vi.fn();
vi.mock("@/records/lib/storefront/public-data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/records/lib/storefront/public-data")>()),
  getPublicReviews: (...a: unknown[]) => getPublicReviews(...a),
  getPublicPortfolio: (...a: unknown[]) => getPublicPortfolio(...a),
  getPublicServiceLocations: (...a: unknown[]) => getPublicServiceLocations(...a),
}));
vi.mock("@/records/lib/storage/resolve-photo-url", () => ({
  resolvePhotoUrl: async (u: string | null) => (u ? `${u}?token=signed` : null),
}));
const lapsedFn = vi.fn();
const neverAskedFn = vi.fn();
vi.mock("@/records/lib/growth/growth-sql", () => ({
  loadLapsedCustomers: (...a: unknown[]) => lapsedFn(...a),
  countFinishedJobsNeverAsked: (...a: unknown[]) => neverAskedFn(...a),
}));
const inspect = vi.fn();
vi.mock("@/records/lib/growth/print-image", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/records/lib/growth/print-image")>()),
  inspectPrintImage: (...a: unknown[]) => inspect(...a),
}));

const ctx = {
  providerProfileId: "profile-a",
  userId: "user-a",
  stytchUserId: "stytch-a",
  scopes: ["village:read"],
  grantId: "grant-a",
  clientId: "client-a",
  timezone: "America/New_York",
};

const PROFILE = {
  id: "profile-a",
  userId: "user-a",
  businessName: "Ridge Wash Co",
  slug: "ridge-wash",
  storefrontEnabled: true,
  isPubliclyVisible: true,
  profilePhotoUrl: "https://x.supabase.co/storage/v1/object/sign/photos/logo.png?token=old",
  storefrontHeadline: "Driveways and decks, done right",
  storefrontDescription: null,
  externalPhone: "+14045550123",
  showRatings: true,
  serviceAreaZips: ["30319"],
  serviceRadiusMiles: 10,
  referralEnabled: false,
  referralCreditCents: 2000,
  user: { firstName: "Jake", lastName: "Ortiz", isMinor: false, parentLinkAsMinor: null },
};

function payload(result: { content: Array<{ type: string; text?: string }> }) {
  return JSON.parse(result.content[0]?.text ?? "{}");
}

function seedGrowth() {
  profileFindUnique.mockResolvedValue(PROFILE);
  sumViews.mockResolvedValue(3);
  bookingCount.mockResolvedValue(2);
  leadCount.mockResolvedValue(0);
  reviewRequestCount.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
  reviewCount.mockResolvedValueOnce(0).mockResolvedValueOnce(2);
  googleReviewCount.mockResolvedValueOnce(0).mockResolvedValueOnce(0);
  neverAskedFn.mockResolvedValue(3);
  lapsedFn.mockResolvedValue({ count: 2, firstNames: ["Marcus", "Dana"] });
  serviceCount.mockResolvedValue(3);
  availabilityCount.mockResolvedValue(5);
  locationCount.mockResolvedValue(1);
  portfolioCount.mockResolvedValue(0);
  quizPath.mockResolvedValue(null);
  invoiceGroupBy.mockResolvedValue([]);
}

describe("get_growth_check", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads only the signed-in provider's rows and ranks moves from their numbers", async () => {
    seedGrowth();
    const { getGrowthCheck } = await import("@/records/lib/mcp/tools/get-growth-check");
    const out = payload(await getGrowthCheck(ctx));

    expect(profileFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "profile-a" } }),
    );
    for (const fn of [bookingCount, leadCount, reviewRequestCount, serviceCount, portfolioCount]) {
      for (const call of fn.mock.calls) {
        const where = (call[0] as { where: Record<string, unknown> }).where;
        expect(where.providerProfileId ?? where.sourceProviderId).toBe("profile-a");
      }
    }
    expect(lapsedFn).toHaveBeenCalledWith("profile-a", expect.any(Date));
    expect(neverAskedFn).toHaveBeenCalledWith("profile-a", expect.any(Date), expect.any(Date));
    // New bookings count real jobs only, never holds or quotes.
    expect(bookingCount).toHaveBeenCalledWith({
      where: expect.objectContaining({
        providerProfileId: "profile-a",
        status: {
          in: ["accepted", "escrow_funded", "in_progress", "completed", "confirmed", "paid_out"],
        },
      }),
    });

    expect(out.bookingPage).toEqual({
      live: true,
      url: "https://village.example.com/s/ridge-wash",
      qrImageUrl: "https://village.example.com/api/qr/s/ridge-wash.png",
      qrSvgUrl: "https://village.example.com/api/qr/s/ridge-wash.svg",
    });
    expect(out.reviews.finishedJobsNeverAsked).toBe(3);
    expect(out.lapsedCustomers.count).toBe(2);
    expect(out.lapsedCustomers.firstNames).toEqual(["Marcus", "Dana"]);
    expect(out.profileGaps).toEqual(["description", "before and after photos"]);
    expect(out.referralCredit).toEqual({ enabled: false, amount: "$20" });
    expect(out.moves[0].id).toBe("ask_for_reviews");
    expect(out.moves[0].doNow).toBeTruthy();
    expect(out.moves.at(-1).id).toBe("post_in_neighborhood_groups");
    expect(JSON.stringify(out)).not.toMatch(/[–—]/);
  });

  it("errors when the token has no provider profile", async () => {
    profileFindUnique.mockResolvedValue(null);
    const { getGrowthCheck } = await import("@/records/lib/mcp/tools/get-growth-check");
    const result = await getGrowthCheck(ctx);
    expect("isError" in result && result.isError).toBe(true);
  });

  it("hides the link and QR when a minor's page is not approved", async () => {
    seedGrowth();
    profileFindUnique.mockResolvedValue({
      ...PROFILE,
      user: { ...PROFILE.user, isMinor: true, parentLinkAsMinor: { status: "pending" } },
    });
    const { getGrowthCheck } = await import("@/records/lib/mcp/tools/get-growth-check");
    const out = payload(await getGrowthCheck(ctx));
    expect(out.bookingPage.live).toBe(false);
    expect(out.bookingPage.qrImageUrl).toBeNull();
    expect(out.moves[0].id).toBe("publish_booking_page");
  });
});

describe("get_marketing_kit", () => {
  beforeEach(() => vi.clearAllMocks());

  it("refuses until the booking page is live", async () => {
    profileFindUnique.mockResolvedValue({ ...PROFILE, storefrontEnabled: false });
    const { getMarketingKit } = await import("@/records/lib/mcp/tools/get-marketing-kit");
    const result = await getMarketingKit(ctx);
    expect("isError" in result && result.isError).toBe(true);
    expect(serviceFindMany).not.toHaveBeenCalled();
  });

  it("returns print-ready facts, public photos only, and small image previews", async () => {
    profileFindUnique.mockResolvedValue(PROFILE);
    serviceFindMany.mockResolvedValue([
      {
        name: "Driveway wash",
        description: null,
        pricingType: "flat",
        basePriceCents: 15000,
        unitLabel: null,
      },
      {
        name: "Deck wash",
        description: "Soft wash",
        pricingType: "per_unit",
        basePriceCents: 45,
        unitLabel: "sq ft",
      },
      {
        name: "Roof wash",
        description: null,
        pricingType: "starts_at",
        basePriceCents: 30000,
        unitLabel: null,
      },
      {
        name: "Custom job",
        description: null,
        pricingType: "starts_at",
        basePriceCents: 0,
        unitLabel: null,
      },
    ]);
    packageFindMany.mockResolvedValue([]);
    getPublicServiceLocations.mockResolvedValue([{ label: "Brookhaven, GA, USA", zip: null }]);
    getPublicReviews.mockResolvedValue([
      {
        id: "r1",
        source: "village",
        customerName: "Dana K.",
        rating: 5,
        body: "Driveway looks brand new. On time and friendly.",
        serviceName: null,
        createdAt: "2026-09-01",
      },
      {
        id: "r2",
        source: "google",
        customerName: "Sam P.",
        rating: 3,
        body: "It was fine overall, a bit late.",
        serviceName: null,
        createdAt: "2026-08-01",
      },
      {
        id: "r3",
        source: "village",
        customerName: "Lee W.",
        rating: 5,
        body: "ok",
        serviceName: null,
        createdAt: "2026-08-01",
      },
    ]);
    getPublicPortfolio.mockResolvedValue([
      {
        id: "p1",
        name: "Oak St driveway",
        mediaKind: "before_after",
        beforePhotoUrl: "https://x/b1.jpg",
        afterPhotoUrl: "https://x/a1.jpg",
        categoryName: "Driveway wash",
      },
      {
        id: "p2",
        name: "Clip",
        mediaKind: "clip",
        beforePhotoUrl: null,
        afterPhotoUrl: null,
        categoryName: null,
      },
    ]);
    inspect
      .mockResolvedValueOnce({
        width: 320,
        height: 320,
        preview: { data: "TE9HTw==", mimeType: "image/jpeg" },
      })
      .mockResolvedValueOnce({
        width: 1600,
        height: 1200,
        preview: { data: "UEhPVE8=", mimeType: "image/jpeg" },
      });

    const { getMarketingKit } = await import("@/records/lib/mcp/tools/get-marketing-kit");
    const result = await getMarketingKit(ctx);
    const out = payload(result as { content: Array<{ type: string; text?: string }> });

    expect(serviceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ providerProfileId: "profile-a" }),
      }),
    );
    expect(out.services.map((s: { price: string }) => s.price)).toEqual([
      "$150",
      "$0.45 / sq ft",
      "From $300",
      null,
    ]);
    expect(out.phone).toBe("(404) 555-0123");
    expect(out.serviceArea).toBe("Brookhaven +10 mi");
    // Below 4 stars and too-short reviews are left off the print piece.
    expect(out.reviews).toEqual([
      { name: "Dana K.", rating: 5, text: "Driveway looks brand new. On time and friendly." },
    ]);
    expect(out.beforeAfterPhotos).toEqual([
      {
        title: "Oak St driveway",
        service: "Driveway wash",
        beforeUrl: "https://x/b1.jpg?token=signed",
        afterUrl: "https://x/a1.jpg?token=signed",
      },
    ]);
    expect(out.qrImageUrl).toBe("https://village.example.com/api/qr/s/ridge-wash.png");
    expect(out.logo.lowResolutionWarning).toMatch(/320 x 320 px/);
    expect(out.printFacts.eddmPostcard).toContain("6.125");
    expect(out.printFacts.mailboxRule).toContain("mailbox");
    expect(inspect).toHaveBeenCalledWith(PROFILE.profilePhotoUrl, {
      withPreview: true,
      ownerUserId: "user-a",
    });
    const images = (result as { content: Array<{ type: string }> }).content.filter(
      (c) => c.type === "image",
    );
    expect(images).toHaveLength(2);
    expect(JSON.stringify(out)).not.toMatch(/[–—]/);
  });

  it("leaves reviews out when the owner hides ratings", async () => {
    profileFindUnique.mockResolvedValue({ ...PROFILE, showRatings: false });
    serviceFindMany.mockResolvedValue([]);
    packageFindMany.mockResolvedValue([]);
    getPublicServiceLocations.mockResolvedValue([]);
    getPublicPortfolio.mockResolvedValue([]);
    inspect.mockResolvedValue({ width: null, height: null, preview: null });
    const { getMarketingKit } = await import("@/records/lib/mcp/tools/get-marketing-kit");
    const out = payload(
      (await getMarketingKit(ctx)) as { content: Array<{ type: string; text?: string }> },
    );
    expect(getPublicReviews).not.toHaveBeenCalled();
    expect(out.reviews).toEqual([]);
    expect(out.serviceArea).toBe("30319");
  });
});

describe("get_season_relaunch", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads only the signed-in provider and never returns phone numbers", async () => {
    vi.resetModules();
    const seasonCustomers = vi.fn().mockResolvedValue([
      {
        id: "cust-1",
        name: "Marcus Bell",
        visits: 9,
        lastAt: new Date(Date.UTC(2026, 8, 12)),
        hasUpcoming: false,
        lastService: "Lawn Mowing",
        months: [6, 7, 8, 9],
        hasPhone: true,
        paidCents: 40500,
      },
    ]);
    const seasonMonths = vi.fn().mockResolvedValue([
      { month: 6, jobs: 10 },
      { month: 7, jobs: 12 },
    ]);
    vi.doMock("@/records/lib/growth/relaunch-sql", () => ({
      loadSeasonCustomers: seasonCustomers,
      loadSeasonMonths: seasonMonths,
    }));
    profileFindUnique.mockResolvedValue(PROFILE);
    const customerCount = vi.fn().mockResolvedValue(3);
    const { prisma } = await import("@/records/lib/prisma");
    (prisma.customer as unknown as { count: typeof customerCount }).count = customerCount;

    const { getSeasonRelaunch } = await import("@/records/lib/mcp/tools/get-season-relaunch");
    const out = payload(await getSeasonRelaunch(ctx));

    expect(profileFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "profile-a" } }),
    );
    expect(seasonCustomers.mock.calls[0]![0]).toBe("profile-a");
    // Lead-only customers (not booked yet) are not counted as customers.
    expect(customerCount).toHaveBeenCalledWith({
      where: { providerProfileId: "profile-a", AND: [LISTED_CUSTOMER_WHERE] },
    });
    expect(out.summary).toContain("Ridge Wash Co: last season ran June to July with 22 jobs");
    expect(out.toReachOut.customers[0]).toMatchObject({ firstName: "Marcus", spent: "$405" });
    expect(out.otherContacts).toBe(2);
    expect(out.bookingPageUrl).toContain("/s/ridge-wash");
    expect(JSON.stringify(out)).not.toMatch(/\+1\d{10}|phone"\s*:/);
    vi.doUnmock("@/records/lib/growth/relaunch-sql");
  });
});
