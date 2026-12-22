// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const {
  linkFind,
  connFind,
  connFindMany,
  upsert,
  deleteRoutes,
  deleteSpend,
  linkUpdate,
  recordEvent,
} = vi.hoisted(() => ({
  deleteSpend: vi.fn(),
  linkFind: vi.fn(),
  connFind: vi.fn(),
  connFindMany: vi.fn(),
  upsert: vi.fn(),
  deleteRoutes: vi.fn(),
  linkUpdate: vi.fn(),
  recordEvent: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => {
  const tx = {
    metaFormRoute: { deleteMany: deleteRoutes },
    metaCampaignSpend: { deleteMany: deleteSpend },
    metaPageConnection: { upsert },
    metaConnectLink: { updateMany: linkUpdate },
  };
  return {
    prisma: {
      metaConnectLink: { findUnique: linkFind },
      metaPageConnection: { findUnique: connFind, findMany: connFindMany },
      $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    },
  };
});
vi.mock("@/records/lib/meta/connect/events", () => ({ recordMetaConnectionEvent: recordEvent }));
vi.mock("@/records/lib/meta/connect/form-routes", () => ({ syncFormRoutes: vi.fn() }));
const { mirror } = vi.hoisted(() => ({ mirror: vi.fn() }));
vi.mock("@/records/lib/meta/health/lead-ads-events", () => ({ mirrorLeadAdsEvent: mirror }));

import { connectPickedPage, listPageChoices } from "@/records/lib/meta/connect/connect-page";
import { META_CONNECT_SCOPES } from "@/records/lib/meta/connect/graph";
import { decryptMetaToken } from "@/records/lib/meta/token-crypto";
import type { MetaConnectSession } from "@/records/lib/meta/connect/session";

const PROFILE = "4f0c6a6e-7a0b-4c3e-9d6f-1a2b3c4d5e6f";
const OTHER = "9f0c6a6e-7a0b-4c3e-9d6f-1a2b3c4d5e6f";

const session = (over: Partial<MetaConnectSession> = {}): MetaConnectSession => ({
  v: 1,
  nonce: "n",
  mode: "link",
  providerProfileId: PROFILE,
  linkId: "link1",
  linkToken: "tok",
  userToken: "ut",
  metaUserId: "mu1",
  metaName: "Sam O.",
  connectionId: null,
  exp: 2_000_000_000,
  ...over,
});

const page = {
  id: "p1",
  name: "Ridgeline Lawn & Wash",
  accessToken: "page-token",
  tasks: ["ADVERTISE"],
  instagramUsername: "ridgeline",
};
const openLink = {
  id: "link1",
  providerProfileId: PROFILE,
  sentToName: "Sam Ortiz",
  sentToEmail: "sam@peachtreesocial.example.com",
  expiresAt: new Date(Date.now() + 86_400_000),
  usedAt: null,
  revokedAt: null,
  connectionId: null,
};

const deps = (over: Record<string, unknown> = {}) => ({
  fetchPages: vi.fn(async () => [page]),
  fetchScopes: vi.fn(async () => [...META_CONNECT_SCOPES]),
  subscribe: vi.fn(async () => true),
  fetchForms: vi.fn(async () => [
    { id: "f1", name: "Fall cleanup form", status: "ACTIVE", questions: [] },
  ]),
  leadsAccess: vi.fn(async () => "granted" as const),
  fetchAds: vi.fn(async () => [{ id: "act_1", name: "Ridgeline Ads" }]),
  queueSpendFetch: vi.fn(async () => undefined),
  syncForms: vi.fn(async () => [
    {
      formId: "f1",
      formName: "Fall cleanup form",
      enabled: true,
      archived: false,
      questionMap: {},
    },
  ]),
  ...over,
});

describe("connectPickedPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.META_TOKEN_KEY = Buffer.alloc(32, 3).toString("base64");
    linkFind.mockResolvedValue(openLink);
    connFind.mockResolvedValue(null);
    upsert.mockResolvedValue({ id: "conn1" });
    linkUpdate.mockResolvedValue({ count: 1 });
  });
  afterEach(() => {
    delete process.env.META_TOKEN_KEY;
  });

  it("keeps the person's token for ad spend and queues the first spend fetch", async () => {
    const d = deps();
    await connectPickedPage(session({ userTokenExpiresAt: "2027-01-30T12:00:00.000Z" }), "p1", d);
    const data = upsert.mock.calls[0]![0].create;
    expect(data.spendBlocked).toBeNull();
    // The token's own end, so the daily check warns the connector 7 days ahead (re-armed).
    expect(data.adsTokenExpiresAt).toEqual(new Date("2027-01-30T12:00:00.000Z"));
    expect(data.adsTokenWarnedAt).toBeNull();
    expect(data.adsTokenCiphertext).not.toContain("ut");
    expect(decryptMetaToken(data.adsTokenCiphertext)).toBe("ut");
    expect(d.queueSpendFetch).toHaveBeenCalledWith("conn1");
  });

  it("a different Page drops the old Page's ad spend and starts spend from today", async () => {
    connFind.mockResolvedValue({
      id: "conn1",
      providerProfileId: PROFILE,
      pageId: "p0",
      status: "active",
      lastCheckedAt: new Date(),
      stoppedAt: null,
    });
    await connectPickedPage(session(), "p1", deps());
    expect(deleteSpend).toHaveBeenCalledWith({ where: { connectionId: "conn1" } });
    const update = upsert.mock.calls[0]![0].update;
    expect(update.spendFetchedAt).toBeNull();
    expect(update.createdAt).toBeInstanceOf(Date);
  });

  it("the same Page again keeps its spend and connect day", async () => {
    connFind.mockResolvedValue({
      id: "conn1",
      providerProfileId: PROFILE,
      pageId: "p1",
      status: "needs_reconnect",
      lastCheckedAt: new Date(),
      stoppedAt: new Date(),
    });
    await connectPickedPage(session(), "p1", deps({ queueGapPull: vi.fn(async () => undefined) }));
    expect(deleteSpend).not.toHaveBeenCalled();
    const update = upsert.mock.calls[0]![0].update;
    expect(update).not.toHaveProperty("createdAt");
    expect(update).not.toHaveProperty("spendFetchedAt");
  });

  it("keeps no token for spend without a shared ad account", async () => {
    const d = deps({ fetchAds: vi.fn(async () => []) });
    const out = await connectPickedPage(session(), "p1", d);
    expect(out.kind).toBe("connected");
    const data = upsert.mock.calls[0]![0].create;
    expect(data).toMatchObject({
      adsTokenCiphertext: null,
      adsTokenExpiresAt: null,
      spendBlocked: "no_ad_account",
    });
    expect(d.queueSpendFetch).not.toHaveBeenCalled();
  });

  it("connects, encrypts the Page token, uses up the link and logs it", async () => {
    const out = await connectPickedPage(session(), "p1", deps());
    expect(out.kind).toBe("connected");
    const data = upsert.mock.calls[0]![0].create;
    expect(data).toMatchObject({
      providerProfileId: PROFILE,
      pageId: "p1",
      connectedByKind: "link",
      connectedByName: "Sam Ortiz",
      alertEmail: "sam@peachtreesocial.example.com",
      linkId: "link1",
      adAccountId: "act_1",
      status: "active",
    });
    expect(data.tokenCiphertext).not.toContain("page-token");
    expect(decryptMetaToken(data.tokenCiphertext)).toBe("page-token");
    expect(linkUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "link1", usedAt: null, revokedAt: null }),
        data: expect.objectContaining({ connectionId: "conn1" }),
      }),
    );
    expect(recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "connected", connectionId: "conn1" }),
    );
  });

  it("reconnecting a stopped Page closes the owner's item and pulls in the leads from the gap", async () => {
    const lastGood = new Date("2026-12-13T14:41:00Z");
    const stoppedAt = new Date("2026-12-14T14:41:00Z");
    connFind.mockResolvedValue({
      id: "conn1",
      providerProfileId: PROFILE,
      pageId: "p1",
      status: "needs_reconnect",
      lastCheckedAt: lastGood,
      stoppedAt,
    });
    const queueGapPull = vi.fn(async () => undefined);
    const out = await connectPickedPage(session(), "p1", deps({ queueGapPull }));
    expect(out.kind).toBe("connected");
    const data = upsert.mock.calls[0]![0].update;
    // The last good check stays, so the daily check covers the gap too.
    expect(data).toMatchObject({
      status: "active",
      lastCheckedAt: lastGood,
      stoppedAt: null,
      expiryWarnedAt: null,
    });
    expect(queueGapPull).toHaveBeenCalledWith({ connectionId: "conn1", gapSince: lastGood });
    expect(mirror).toHaveBeenCalledWith(PROFILE, {
      kind: "reconnected",
      idempotencyKey: `meta-reconnected:conn1:${stoppedAt.toISOString()}`,
      pageName: "Ridgeline Lawn & Wash",
    });
    expect(recordEvent).toHaveBeenCalledWith(expect.objectContaining({ kind: "reconnected" }));
  });

  it("an active connection checked again pulls no gap", async () => {
    connFind.mockResolvedValue({
      id: "conn1",
      providerProfileId: PROFILE,
      pageId: "p1",
      status: "active",
      lastCheckedAt: new Date(),
      stoppedAt: null,
    });
    const queueGapPull = vi.fn(async () => undefined);
    await connectPickedPage(session(), "p1", deps({ queueGapPull }));
    expect(queueGapPull).not.toHaveBeenCalled();
    expect(mirror).not.toHaveBeenCalled();
  });

  it("does not connect when leads access is missing, and logs the failed check", async () => {
    const out = await connectPickedPage(
      session(),
      "p1",
      deps({ leadsAccess: vi.fn(async () => "missing") }),
    );
    expect(out.kind).toBe("missing");
    expect(upsert).not.toHaveBeenCalled();
    expect(linkUpdate).not.toHaveBeenCalled();
    expect(recordEvent).toHaveBeenCalledWith(expect.objectContaining({ kind: "check_failed" }));
  });

  it("a Page with no lead forms is not reported as having leads access", async () => {
    const leadsAccess = vi.fn(async () => "granted" as const);
    const out = await connectPickedPage(
      session(),
      "p1",
      deps({ fetchForms: vi.fn(async () => []), leadsAccess }),
    );
    expect(out.kind).toBe("missing");
    if (out.kind !== "missing") return;
    expect(out.check.items.find((i) => i.key === "leads_access")).toMatchObject({
      ok: false,
      leadsAccess: "unknown",
      noForms: true,
    });
    expect(leadsAccess).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("refuses a Page already on another business", async () => {
    connFind.mockImplementation(async ({ where }: { where: { pageId?: string } }) =>
      where.pageId ? { providerProfileId: OTHER } : null,
    );
    await expect(connectPickedPage(session(), "p1", deps())).resolves.toEqual({ kind: "taken" });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("refuses a used or expired link", async () => {
    linkFind.mockResolvedValue({ ...openLink, usedAt: new Date(), connectionId: "connX" });
    await expect(connectPickedPage(session(), "p1", deps())).resolves.toEqual({
      kind: "link_closed",
    });
    linkFind.mockResolvedValue({ ...openLink, expiresAt: new Date(Date.now() - 1000) });
    await expect(connectPickedPage(session(), "p1", deps())).resolves.toEqual({
      kind: "link_closed",
    });
  });

  it("refuses when someone else used the link a moment earlier", async () => {
    linkUpdate.mockResolvedValue({ count: 0 });
    await expect(connectPickedPage(session(), "p1", deps())).resolves.toEqual({
      kind: "link_closed",
    });
    expect(recordEvent).not.toHaveBeenCalledWith(expect.objectContaining({ kind: "connected" }));
  });

  it("lets the same connector check again after connecting", async () => {
    linkFind.mockResolvedValue({ ...openLink, usedAt: new Date(), connectionId: "conn1" });
    const out = await connectPickedPage(session({ connectionId: "conn1" }), "p1", deps());
    expect(out.kind).toBe("connected");
  });

  it("an owner connection has no connector email and records 'by you'", async () => {
    const out = await connectPickedPage(
      session({ mode: "owner", linkId: null, linkToken: null }),
      "p1",
      deps(),
    );
    expect(out.kind).toBe("connected");
    expect(upsert.mock.calls[0]![0].create).toMatchObject({
      connectedByKind: "owner",
      connectedByName: null,
      alertEmail: null,
      linkId: null,
    });
    expect(linkFind).not.toHaveBeenCalled();
  });

  it("a Page not on this Facebook account is not found", async () => {
    await expect(connectPickedPage(session(), "nope", deps())).resolves.toEqual({
      kind: "page_not_found",
    });
  });
});

describe("listPageChoices", () => {
  it("marks Pages already on another business", async () => {
    connFindMany.mockResolvedValue([{ pageId: "p2", providerProfileId: OTHER }]);
    const pages = await listPageChoices(session(), {
      fetchPages: vi.fn(async () => [page, { ...page, id: "p2", name: "Brookhaven Pool Co" }]),
    });
    expect(pages.map((p) => [p.id, p.takenByOther])).toEqual([
      ["p1", false],
      ["p2", true],
    ]);
    expect(JSON.stringify(pages)).not.toContain("page-token");
  });
});
