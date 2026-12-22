import { beforeEach, describe, expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({
  fetchLinkCheck: vi.fn(),
  fetchLinkChecksDue: vi.fn(),
}));
const db = vi.hoisted(() => ({ eventFindMany: vi.fn(), eventCreate: vi.fn() }));
const notifyProvider = vi.hoisted(() => vi.fn());
const reserve = vi.hoisted(() => vi.fn());
const withinHours = vi.hoisted(() => vi.fn());
const findOwner = vi.hoisted(() => vi.fn());
const ensureThread = vi.hoisted(() => vi.fn());

vi.mock("@/lib/village/link-check-client", () => client);
vi.mock("@/lib/village/booking-page-client", () => ({
  isVillageCallError: (v: unknown) =>
    typeof v === "object" && v !== null && (v as { ok?: unknown }).ok === false,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { conversationEvent: { findMany: db.eventFindMany, create: db.eventCreate } },
}));
vi.mock("@/lib/delivery/notify-provider", () => ({ notifyProvider }));
vi.mock("@/lib/delivery/proactive-sms-budget", () => ({
  isWithinProactiveSendHours: withinHours,
  reserveProviderProactiveSms: reserve,
}));
vi.mock("@/lib/identity/tenant-provider-actor", () => ({ findTenantProviderActor: findOwner }));
vi.mock("@/lib/inbox/ensure-provider-thread", () => ({ ensureProviderThread: ensureThread }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import {
  dueNudgeStep,
  isLinkCheckSlot,
  runLinkCheckNudges,
  trafficNudgeText,
} from "@/lib/growth/link-check-nudges";
import type { LinkCheck } from "@/lib/village/link-check-client";

const NOW = new Date("2026-11-19T18:05:00Z");
const DAY = 24 * 60 * 60 * 1000;
const TENANT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const PHONE = "+19091000001";

const CHECK: LinkCheck = {
  businessName: "EG Landscaping",
  firstName: "Ethan",
  stage: "needs_traffic",
  claim: {
    state: "claimed",
    claimedAt: null,
    openLinkExpiresAt: null,
    openLinkSentAt: null,
    canSendLink: true,
  },
  traffic: { hasTraffic: true, pageViews14d: 9, pageViews30d: 9, newBookings30d: 0, newLeads30d: 0 },
  bookingPage: {
    live: true,
    url: "https://village.example.com/s/eg-landscaping",
    qrImageUrl: "https://village.example.com/api/qr/s/eg-landscaping.png",
    qrSvgUrl: null,
  },
  websiteHelp: { name: "Avery", phoneE164: "+14041000006", email: null },
  doorHangerOffer: { quantity: 1000, priceCents: 3000 },
  talkingPoints: [],
  claimFaq: [],
};

describe("schedule", () => {
  it("runs in the 18:00 UTC sweep only", () => {
    expect(isLinkCheckSlot(NOW)).toBe(true);
    expect(isLinkCheckSlot(new Date("2026-11-19T18:35:00Z"))).toBe(false);
    expect(isLinkCheckSlot(new Date("2026-11-19T17:05:00Z"))).toBe(false);
  });

  it("sends three texts at most, on schedule and three days apart", () => {
    const base = { now: NOW, lastSentAt: null };
    expect(dueNudgeStep({ ...base, daysSinceSetup: 2, sentCount: 0 })).toBeNull();
    expect(dueNudgeStep({ ...base, daysSinceSetup: 3, sentCount: 0 })).toBe(0);
    expect(dueNudgeStep({ ...base, daysSinceSetup: 10, sentCount: 1 })).toBe(1);
    expect(
      dueNudgeStep({ ...base, daysSinceSetup: 11, sentCount: 1, lastSentAt: new Date(NOW.getTime() - DAY) }),
    ).toBeNull();
    expect(dueNudgeStep({ ...base, daysSinceSetup: 40, sentCount: 3 })).toBeNull();
  });
});

describe("copy", () => {
  it("keeps to the conversation bar", () => {
    for (const text of [0, 1, 2].map((s) => trafficNudgeText(s, CHECK))) {
      expect(text).not.toMatch(/\u2014|\breply [A-Z]{2,}\b/);
      expect(text.startsWith("Hi Ethan, ")).toBe(true);
    }
  });

  it("asks about posting the link, then offers Avery's help with print, then Facebook and websites", () => {
    expect(trafficNudgeText(0, CHECK)).toContain("Have you posted it around online");
    expect(trafficNudgeText(0, CHECK)).toContain("Facebook and Nextdoor");
    expect(trafficNudgeText(0, CHECK)).toContain("https://village.example.com/s/eg-landscaping");
    expect(trafficNudgeText(1, CHECK)).toContain("I can contact Avery to see if he can make you door hangers or flyers");
    expect(trafficNudgeText(1, CHECK)).toContain("Would that be of interest?");
    expect(trafficNudgeText(2, CHECK)).toContain("Website field of your Facebook business page");
    expect(trafficNudgeText(2, CHECK)).toContain("Avery can set Village up on it");
  });

  it("asks about interest and never takes an order or leads with a price", () => {
    for (const text of [0, 1, 2].map((s) => trafficNudgeText(s, CHECK))) {
      expect(text).not.toMatch(/\$\d|Want them\?|we can design and order/);
    }
  });
});

describe("runLinkCheckNudges", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.fetchLinkChecksDue.mockResolvedValue([
      { providerProfileId: TENANT, stage: "needs_traffic", daysSinceSetup: 4 },
    ]);
    client.fetchLinkCheck.mockResolvedValue(CHECK);
    db.eventFindMany.mockResolvedValue([]);
    withinHours.mockResolvedValue(true);
    reserve.mockResolvedValue(true);
    findOwner.mockResolvedValue({ id: "actor-1", phoneE164: PHONE });
    ensureThread.mockResolvedValue("conv-1");
    notifyProvider.mockResolvedValue({ ok: true });
  });

  it("asks about posting the link first, with no QR image, recording the nudge first", async () => {
    await expect(runLinkCheckNudges(NOW)).resolves.toEqual({ due: 1, sent: 1, failed: 0 });
    expect(db.eventCreate.mock.calls[0]?.[0].data.metadata).toMatchObject({
      kind: "link_check_nudge",
      track: "traffic",
      step: 0,
    });
    expect(notifyProvider.mock.calls[0]?.[0].mediaImageUrls).toBeUndefined();
    expect(db.eventCreate.mock.invocationCallOrder[0]).toBeLessThan(
      notifyProvider.mock.invocationCallOrder[0]!,
    );
  });

  it("sends the QR code with the second text, the one that offers print", async () => {
    client.fetchLinkChecksDue.mockResolvedValue([
      { providerProfileId: TENANT, stage: "needs_traffic", daysSinceSetup: 11 },
    ]);
    db.eventFindMany.mockResolvedValue([{ createdAt: new Date(NOW.getTime() - 7 * DAY) }]);
    await expect(runLinkCheckNudges(NOW)).resolves.toEqual({ due: 1, sent: 1, failed: 0 });
    expect(db.eventCreate.mock.calls[0]?.[0].data.metadata).toMatchObject({ step: 1 });
    expect(notifyProvider.mock.calls[0]?.[0]).toMatchObject({
      mediaImageUrls: ["https://village.example.com/api/qr/s/eg-landscaping.png"],
    });
  });

  it("never texts an owner who has not claimed, whatever the due list says", async () => {
    client.fetchLinkChecksDue.mockResolvedValue([
      { providerProfileId: TENANT, stage: "needs_claim", daysSinceSetup: 4 },
      { providerProfileId: TENANT, stage: "needs_claim_and_traffic", daysSinceSetup: 4 },
      { providerProfileId: TENANT, stage: "needs_traffic", daysSinceSetup: 4 },
    ]);
    client.fetchLinkCheck.mockResolvedValue({ ...CHECK, claim: { ...CHECK.claim, state: "unclaimed" } });
    await expect(runLinkCheckNudges(NOW)).resolves.toMatchObject({ sent: 0 });
    expect(reserve).not.toHaveBeenCalled();
    expect(notifyProvider).not.toHaveBeenCalled();
  });

  it("does not send past the budget", async () => {
    reserve.mockResolvedValue(false);
    await expect(runLinkCheckNudges(NOW)).resolves.toMatchObject({ sent: 0 });
    expect(notifyProvider).not.toHaveBeenCalled();
  });

  it("waits outside the owner's hours and skips owners no longer behind", async () => {
    withinHours.mockResolvedValueOnce(false);
    await expect(runLinkCheckNudges(NOW)).resolves.toMatchObject({ sent: 0 });
    client.fetchLinkCheck.mockResolvedValue({ ...CHECK, stage: "on_track" });
    await expect(runLinkCheckNudges(NOW)).resolves.toMatchObject({ sent: 0 });
    expect(notifyProvider).not.toHaveBeenCalled();
  });

  it("does nothing when Village can't list who is due", async () => {
    client.fetchLinkChecksDue.mockResolvedValue({ ok: false, status: 503, error: "x" });
    await expect(runLinkCheckNudges(NOW)).resolves.toEqual({ due: 0, sent: 0, failed: 0 });
  });
});
