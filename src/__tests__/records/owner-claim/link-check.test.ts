import { beforeEach, describe, expect, it, vi } from "vitest";

const profileFindUnique = vi.fn();
const profileFindMany = vi.fn();
const tokenFindMany = vi.fn();
const bookingCount = vi.fn();
const leadCount = vi.fn();
const queryRaw = vi.fn();
const sumViews = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    providerProfile: {
      findUnique: (a: unknown) => profileFindUnique(a),
      findMany: (a: unknown) => profileFindMany(a),
    },
    ownerClaimToken: { findMany: (a: unknown) => tokenFindMany(a) },
    booking: { count: (a: unknown) => bookingCount(a) },
    lead: { count: (a: unknown) => leadCount(a) },
    $queryRaw: (...a: unknown[]) => queryRaw(...a),
  },
}));
vi.mock("@/records/lib/storefront/pageviews", () => ({
  sumStorefrontPageViews: (a: { start: Date; end: Date }) => sumViews(a),
}));

import {
  claimStateFrom,
  linkCheckStage,
  linkTalkingPoints,
  listLinkChecksDue,
  loadLinkCheck,
  type LinkCheckSignals,
} from "@/records/lib/owner-claim/link-check";

const NOW = new Date("2026-11-19T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const PROFILE_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

const quiet: LinkCheckSignals = {
  claim: "claimed",
  pageLive: true,
  pageViews14d: 0,
  newBookings30d: 0,
  newLeads30d: 0,
};

describe("linkCheckStage", () => {
  it("sends the claim link alone when the unclaimed page already gets visits", () => {
    expect(linkCheckStage({ ...quiet, claim: "unclaimed", pageViews14d: 12 })).toBe("needs_claim");
  });

  it("pairs the claim with traffic coaching when nobody visits", () => {
    expect(linkCheckStage({ ...quiet, claim: "unclaimed" })).toBe("needs_claim_and_traffic");
  });

  it("leads with the claim when an unclaimed page is off", () => {
    expect(linkCheckStage({ ...quiet, claim: "unclaimed", pageLive: false })).toBe("needs_claim");
  });

  it("coaches traffic for claimed and self-signup pages with too few visits", () => {
    expect(linkCheckStage({ ...quiet, pageViews14d: 4 })).toBe("needs_traffic");
    expect(linkCheckStage({ ...quiet, claim: "self_signup" })).toBe("needs_traffic");
  });

  it("counts a booking or lead as traffic even with few views", () => {
    expect(linkCheckStage({ ...quiet, newBookings30d: 1 })).toBe("on_track");
    expect(linkCheckStage({ ...quiet, newLeads30d: 1 })).toBe("on_track");
    expect(linkCheckStage({ ...quiet, pageViews14d: 5 })).toBe("on_track");
  });

  it("says the page is off before any traffic coaching", () => {
    expect(linkCheckStage({ ...quiet, pageLive: false })).toBe("page_not_live");
  });
});

describe("claimStateFrom", () => {
  const link = (o: Partial<{ createdAt: Date; expiresAt: Date; claimedAt: Date | null }>) => ({
    createdAt: new Date(NOW.getTime() - DAY),
    expiresAt: new Date(NOW.getTime() + 13 * DAY),
    claimedAt: null,
    ...o,
  });

  it("treats an account with no claim links as a self signup", () => {
    expect(claimStateFrom([], null, NOW).state).toBe("self_signup");
  });

  it("is claimed once a link is used or the owner signs in another way", () => {
    expect(claimStateFrom([link({ claimedAt: NOW })], null, NOW).state).toBe("claimed");
    expect(claimStateFrom([link({})], NOW, NOW).state).toBe("claimed");
  });

  it("reports the open link's expiry while unclaimed, and none once links expire", () => {
    const open = claimStateFrom([link({})], null, NOW);
    expect(open).toMatchObject({ state: "unclaimed" });
    expect(open.openLinkSentAt?.toISOString()).toBe("2026-11-18T12:00:00.000Z");
    expect(open.openLinkExpiresAt?.toISOString()).toBe("2026-12-02T12:00:00.000Z");
    const expired = claimStateFrom([link({ expiresAt: NOW })], null, NOW);
    expect(expired).toMatchObject({ state: "unclaimed", openLinkExpiresAt: null });
  });
});

describe("linkTalkingPoints", () => {
  const help = { name: "Avery", phoneE164: "+14045550100", email: null };
  const base = {
    pageUrl: "https://village.example.com/s/eg-landscaping",
    qrImageUrl: "https://village.example.com/api/qr/s/eg-landscaping.png",
    canSendLink: true,
    help,
  };
  const keys = (stage: Parameters<typeof linkTalkingPoints>[0]["stage"]) =>
    linkTalkingPoints({ ...base, stage }).map((p) => p.key);

  it("covers the claim, then QR, door hangers, Facebook and existing websites", () => {
    expect(keys("needs_claim")).toEqual(["claim_link", "claim_faq"]);
    expect(keys("needs_claim_and_traffic")).toEqual([
      "claim_link",
      "claim_faq",
      "qr_code",
      "door_hangers",
      "facebook_website",
      "existing_website",
    ]);
    expect(keys("needs_traffic")).toEqual([
      "qr_code",
      "door_hangers",
      "facebook_website",
      "existing_website",
    ]);
    expect(keys("page_not_live")).toEqual(["turn_page_on"]);
    expect(keys("on_track")).toEqual(["on_track"]);
  });

  it("puts the QR image, the page link and the $30 door hanger offer in the text", () => {
    const text = linkTalkingPoints({ ...base, stage: "needs_traffic" })
      .map((p) => p.text)
      .join("\n");
    expect(text).toContain(base.qrImageUrl);
    expect(text).toContain("Website field of your Facebook business page");
    expect(text).toContain("1,000 door hangers for $30");
    expect(text).toContain("Ask what they want it to say");
    expect(text).toContain("send it to Avery");
  });

  it("defaults Avery's contact to his cell", async () => {
    const { websiteHelpContact } = await import("@/records/lib/owner-claim/link-check");
    expect(websiteHelpContact()).toEqual({ name: "Avery", phoneE164: "+14041000002", email: null });
  });
});

function liveProfile(overrides: Record<string, unknown> = {}) {
  return {
    userId: "user-1",
    businessName: "EG Landscaping",
    slug: "eg-landscaping",
    storefrontEnabled: true,
    isPubliclyVisible: true,
    user: { firstName: "Ethan", isMinor: false, parentLinkAsMinor: null },
    ...overrides,
  };
}

describe("loadLinkCheck", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    profileFindUnique.mockResolvedValue(liveProfile());
    bookingCount.mockResolvedValue(0);
    leadCount.mockResolvedValue(0);
    sumViews.mockResolvedValue(0);
    queryRaw.mockResolvedValue([{ last_sign_in_at: null }]);
  });

  it("returns the claim stage, the FAQ and the QR for an unclaimed quiet page", async () => {
    tokenFindMany.mockResolvedValue([
      {
        createdAt: new Date(NOW.getTime() - DAY),
        expiresAt: new Date(NOW.getTime() + 13 * DAY),
        claimedAt: null,
      },
    ]);
    const check = await loadLinkCheck(PROFILE_ID, NOW);
    expect(check).toMatchObject({
      stage: "needs_claim_and_traffic",
      claim: { state: "unclaimed", canSendLink: true },
      traffic: { hasTraffic: false, pageViews14d: 0 },
      bookingPage: { live: true, url: expect.stringContaining("/s/eg-landscaping") },
    });
    expect(check?.bookingPage.qrImageUrl).toContain("/api/qr/s/eg-landscaping.png");
    expect(check?.claimFaq.length).toBeGreaterThan(0);
  });

  it("uses a 14-day window for views", async () => {
    tokenFindMany.mockResolvedValue([]);
    await loadLinkCheck(PROFILE_ID, NOW);
    const windows = sumViews.mock.calls.map(([a]) => (NOW.getTime() - a.start.getTime()) / DAY);
    expect(windows).toEqual([14, 30]);
  });

  it("drops the FAQ and the claim link once the page is the owner's", async () => {
    tokenFindMany.mockResolvedValue([]);
    sumViews.mockResolvedValue(40);
    const check = await loadLinkCheck(PROFILE_ID, NOW);
    expect(check).toMatchObject({
      stage: "on_track",
      claim: { state: "self_signup", canSendLink: false },
      claimFaq: [],
    });
  });

  it("hides the QR when the page is off", async () => {
    profileFindUnique.mockResolvedValue(liveProfile({ storefrontEnabled: false }));
    tokenFindMany.mockResolvedValue([]);
    const check = await loadLinkCheck(PROFILE_ID, NOW);
    expect(check).toMatchObject({
      stage: "page_not_live",
      bookingPage: { live: false, qrImageUrl: null },
    });
  });

  it("returns null for an unknown profile", async () => {
    profileFindUnique.mockResolvedValue(null);
    await expect(loadLinkCheck(PROFILE_ID, NOW)).resolves.toBeNull();
  });
});

describe("listLinkChecksDue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    profileFindUnique.mockResolvedValue(liveProfile());
    bookingCount.mockResolvedValue(0);
    leadCount.mockResolvedValue(0);
    queryRaw.mockResolvedValue([{ last_sign_in_at: null }]);
    tokenFindMany.mockResolvedValue([]);
  });

  it("lists pages made in the last 60 days that still need a nudge, skipping on-track ones", async () => {
    profileFindMany.mockResolvedValue([
      { id: "p-quiet", createdAt: new Date(NOW.getTime() - 3 * DAY) },
      { id: "p-busy", createdAt: new Date(NOW.getTime() - 10 * DAY) },
    ]);
    sumViews.mockImplementation(async () => 0);
    bookingCount.mockImplementation(async (a: { where: { providerProfileId: string } }) =>
      a.where.providerProfileId === "p-busy" ? 2 : 0,
    );
    const due = await listLinkChecksDue(NOW);
    expect(due).toEqual([
      { providerProfileId: "p-quiet", stage: "needs_traffic", daysSinceSetup: 3 },
    ]);
    const where = profileFindMany.mock.calls[0]?.[0].where;
    expect((NOW.getTime() - where.createdAt.gte.getTime()) / DAY).toBe(60);
  });

  it("leaves out owners Village set up who have not claimed", async () => {
    profileFindMany.mockResolvedValue([
      { id: "p-unclaimed", createdAt: new Date(NOW.getTime() - 3 * DAY) },
    ]);
    tokenFindMany.mockResolvedValue([
      {
        createdAt: new Date(NOW.getTime() - DAY),
        expiresAt: new Date(NOW.getTime() + 13 * DAY),
        claimedAt: null,
      },
    ]);
    sumViews.mockResolvedValue(0);
    await expect(listLinkChecksDue(NOW)).resolves.toEqual([]);
  });
});
