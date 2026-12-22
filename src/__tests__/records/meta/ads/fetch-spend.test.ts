// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  findConnection: vi.fn(),
  updateConnection: vi.fn(),
  findReceipts: vi.fn(),
  deleteSpend: vi.fn(),
  createSpend: vi.fn(),
  findPages: vi.fn(),
  deletePages: vi.fn(),
  createPages: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    metaPageConnection: { findUnique: h.findConnection, update: h.updateConnection },
    metaLeadReceipt: { findMany: h.findReceipts },
    metaCampaignSpend: { deleteMany: h.deleteSpend, createMany: h.createSpend },
    metaCampaignPage: {
      findMany: h.findPages,
      deleteMany: h.deletePages,
      createMany: h.createPages,
    },
    $transaction: h.transaction,
  },
}));

import { MetaGraphError } from "@/records/lib/meta/connect/graph";
import {
  addDays,
  MAX_AD_ACCOUNTS,
  rankAdAccounts,
  runSpendFetch,
  spendWindow,
} from "@/records/lib/meta/ads/fetch-spend";
import { MetaSpendThrottledError } from "@/records/lib/meta/ads/insights";

// 10:41 UTC on Dec 16 is 5:41am in Atlanta: the owner's day is Dec 16.
const now = new Date("2026-12-16T10:41:00Z");

const connection = (over: Record<string, unknown> = {}) => ({
  id: "conn1",
  status: "active",
  adsTokenCiphertext: "enc",
  pageId: "p1",
  createdAt: new Date("2026-11-01T15:00:00Z"),
  spendFetchedAt: new Date("2026-12-15T10:41:00Z"),
  providerProfile: { timezone: "America/New_York" },
  ...over,
});

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const insightsRow = (campaignId: string, day: string, spend: string, platform = "facebook") => ({
  campaign_id: campaignId,
  campaign_name: `Campaign ${campaignId}`,
  spend,
  account_currency: "USD",
  date_start: day,
  publisher_platform: platform,
});

const deps = (over: Record<string, unknown> = {}) => ({
  decrypt: () => "user-token",
  listAdAccounts: vi.fn(async () => [{ id: "act_1", name: "Ridgeline Ads" }]),
  lookupCampaignPages: vi.fn(async (ids: string[]) =>
    ids.map((campaignId) => ({ campaignId, adAccountId: "act_1", pageIds: ["p1"] })),
  ),
  fetchImpl: vi.fn(async () =>
    ok({
      data: [
        insightsRow("c1", "2026-12-15", "20.00"),
        insightsRow("c1", "2026-12-16", "3.50", "instagram"),
      ],
    }),
  ) as unknown as typeof fetch,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.transaction.mockImplementation(async (ops: unknown[]) => ops);
  h.deleteSpend.mockImplementation((args: unknown) => ({ op: "delete", args }));
  h.createSpend.mockImplementation((args: unknown) => ({ op: "create", args }));
  h.updateConnection.mockImplementation((args: unknown) => ({ op: "update", args }));
  h.deletePages.mockImplementation((args: unknown) => ({ op: "deletePages", args }));
  h.createPages.mockImplementation((args: unknown) => ({ op: "createPages", args }));
  h.findPages.mockResolvedValue([]);
  h.findReceipts.mockResolvedValue([]);
});

describe("spendWindow", () => {
  const connectedAt = new Date("2026-11-01T15:00:00Z");

  it("starts the first fetch at the connect day, not a backfill", () => {
    // Connected this morning: just today.
    expect(spendWindow(now, "America/New_York", null, new Date("2026-12-16T09:00:00Z"))).toEqual({
      since: "2026-12-16",
      until: "2026-12-16",
    });
    // A first fetch that ran late still starts at the connect day.
    expect(spendWindow(now, "America/New_York", null, new Date("2026-12-14T15:00:00Z"))).toEqual({
      since: "2026-12-14",
      until: "2026-12-16",
    });
    // 3am UTC on Dec 16 is still Dec 15 in Los Angeles.
    expect(
      spendWindow(new Date("2026-12-16T03:00:00Z"), "America/Los_Angeles", null, connectedAt).until,
    ).toBe("2026-12-15");
  });

  it("refreshes the last 28 days after that (Meta restates Insights for 28 days)", () => {
    expect(
      spendWindow(now, "America/New_York", new Date("2026-12-15T10:41:00Z"), connectedAt),
    ).toEqual({ since: "2026-11-19", until: "2026-12-16" });
    // Never before the connect day.
    expect(
      spendWindow(
        now,
        "America/New_York",
        new Date("2026-12-15T10:41:00Z"),
        new Date("2026-12-10T15:00:00Z"),
      ).since,
    ).toBe("2026-12-10");
  });

  it("reaches back over missed days, at most 90", () => {
    expect(
      spendWindow(now, "America/New_York", new Date("2026-11-10T10:41:00Z"), connectedAt).since,
    ).toBe("2026-11-10");
    expect(
      spendWindow(
        now,
        "America/New_York",
        new Date("2026-06-01T10:41:00Z"),
        new Date("2026-01-01T00:00:00Z"),
      ).since,
    ).toBe("2026-09-18");
  });

  it("adds days by the calendar", () => {
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("rankAdAccounts", () => {
  it("puts accounts that run this Page's campaigns first, then the rest by id", () => {
    const accounts = ["act_7", "act_2", "act_9", "act_1", "act_5", "act_3", "act_8"].map((id) => ({
      id,
      name: null,
    }));
    const ranked = rankAdAccounts(accounts, new Set(["act_9", "act_8"]));
    expect(ranked).toHaveLength(MAX_AD_ACCOUNTS);
    expect(ranked.map((a) => a.id)).toEqual(["act_8", "act_9", "act_1", "act_2", "act_3"]);
    // "123" and "act_123" are the same account.
    expect(rankAdAccounts([{ id: "123", name: null }], new Set(["act_123"]))[0]!.id).toBe("123");
  });
});

describe("runSpendFetch", () => {
  it("replaces the window with what Meta reports and records the fetch", async () => {
    h.findConnection.mockResolvedValue(connection());
    const d = deps();
    const out = await runSpendFetch("conn1", { now }, d);
    expect(out).toEqual({
      status: "fetched",
      rows: 2,
      accounts: 1,
      since: "2026-11-19",
      until: "2026-12-16",
    });
    expect(h.deleteSpend).toHaveBeenCalledWith({
      where: {
        connectionId: "conn1",
        day: { gte: new Date("2026-11-19T00:00:00Z"), lte: new Date("2026-12-16T00:00:00Z") },
      },
    });
    const created = h.createSpend.mock.calls[0]![0] as { data: Array<Record<string, unknown>> };
    expect(created.data).toEqual([
      expect.objectContaining({
        connectionId: "conn1",
        campaignId: "c1",
        adAccountId: "act_1",
        day: new Date("2026-12-15T00:00:00Z"),
        platform: "facebook",
        spendCents: 2000,
        currency: "USD",
      }),
      expect.objectContaining({ platform: "instagram", spendCents: 350 }),
    ]);
    expect(h.updateConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { spendFetchedAt: now, spendBlocked: null, adAccountId: "act_1" },
      }),
    );
    // One Insights call for the one account, for all 28 days.
    expect(d.fetchImpl).toHaveBeenCalledTimes(1);
    const url = new URL(
      String((d.fetchImpl as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![0]),
    );
    expect(url.searchParams.get("time_increment")).toBe("1");
    // The campaign's Pages were asked once and cached.
    expect(d.lookupCampaignPages).toHaveBeenCalledWith(["c1"], "user-token");
    expect(h.createPages).toHaveBeenCalledWith({
      data: [
        {
          connectionId: "conn1",
          campaignId: "c1",
          adAccountId: "act_1",
          pageIds: ["p1"],
          fetchedAt: now,
        },
      ],
      skipDuplicates: true,
    });
  });

  it("asks Meta about a campaign's Pages at most once a day", async () => {
    h.findConnection.mockResolvedValue(connection());
    h.findPages.mockResolvedValue([
      { campaignId: "c1", fetchedAt: new Date(now.getTime() - 2 * 60 * 60 * 1000) },
    ]);
    const d = deps();
    await runSpendFetch("conn1", { now }, d);
    expect(d.lookupCampaignPages).not.toHaveBeenCalled();

    h.findPages.mockResolvedValue([
      { campaignId: "c1", fetchedAt: new Date(now.getTime() - 23 * 60 * 60 * 1000) },
    ]);
    const next = deps();
    await runSpendFetch("conn1", { now }, next);
    expect(next.lookupCampaignPages).toHaveBeenCalledWith(["c1"], "user-token");
  });

  it("past the lookup cap, asks never-asked campaigns first, then the oldest answers", async () => {
    h.findConnection.mockResolvedValue(connection());
    // 501 campaigns: c0..c499 were asked yesterday, c500 never. A fixed order
    // would ask c0..c499 again and never reach c500.
    const ids = Array.from({ length: 501 }, (_, i) => `c${i}`);
    h.findPages.mockResolvedValue(
      ids.slice(0, 500).map((campaignId, i) => ({
        campaignId,
        fetchedAt: new Date(now.getTime() - (24 * 60 + i) * 60 * 1000),
      })),
    );
    const d = deps({
      fetchImpl: vi.fn(async () =>
        ok({ data: ids.map((id) => insightsRow(id, "2026-12-15", "1.00")) }),
      ) as unknown as typeof fetch,
    });
    await runSpendFetch("conn1", { now }, d);
    const asked = (d.lookupCampaignPages as unknown as { mock: { calls: string[][][] } }).mock
      .calls[0]![0]!;
    expect(asked).toHaveLength(500);
    expect(asked[0]).toBe("c500");
    // c0 has the newest answer of the stale ones, so it waits a day.
    expect(asked).not.toContain("c0");
    expect(asked[1]).toBe("c499");
  });

  it("reads lead campaigns from this Page's receipts only", async () => {
    h.findConnection.mockResolvedValue(connection());
    await runSpendFetch(
      "conn1",
      { now },
      deps({
        listAdAccounts: vi.fn(async () =>
          ["act_1", "act_2", "act_3", "act_4", "act_5", "act_6"].map((id) => ({ id, name: null })),
        ),
      }),
    );
    expect(h.findReceipts).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ connectionId: "conn1", pageId: "p1" }),
      }),
    );
  });

  it("splits the window when Meta says too much data, then keeps it all", async () => {
    h.findConnection.mockResolvedValue(connection());
    const tooMuch = () =>
      new Response(
        JSON.stringify({ error: { code: 100, error_subcode: 1487534, message: "too much" } }),
        { status: 400 },
      );
    const fetchImpl = vi.fn(async (url: string) => {
      const range = JSON.parse(new URL(url).searchParams.get("time_range")!) as {
        since: string;
        until: string;
      };
      if (range.since === "2026-11-19" && range.until === "2026-12-16") return tooMuch();
      return ok({ data: [insightsRow("c1", range.since, "1.00")] });
    }) as unknown as typeof fetch;
    const out = await runSpendFetch("conn1", { now }, deps({ fetchImpl }));
    expect(out).toMatchObject({ status: "fetched", rows: 2, accounts: 1 });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("says spend can't load (not 'no ad account') when even one day is too much", async () => {
    h.findConnection.mockResolvedValue(
      connection({
        spendFetchedAt: new Date("2026-12-16T09:00:00Z"),
        createdAt: new Date("2026-12-16T09:00:00Z"),
      }),
    );
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ error: { code: 100, error_subcode: 1487534, message: "too much" } }),
          { status: 400 },
        ),
    ) as unknown as typeof fetch;
    const out = await runSpendFetch("conn1", { now }, deps({ fetchImpl }));
    expect(out).toEqual({ status: "blocked", blocked: "unavailable" });
    expect(h.updateConnection).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { spendBlocked: "unavailable" } }),
    );
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it("says no ad account when none was shared or the token was never kept", async () => {
    h.findConnection.mockResolvedValue(connection({ adsTokenCiphertext: null }));
    expect(await runSpendFetch("conn1", { now }, deps())).toEqual({
      status: "blocked",
      blocked: "no_ad_account",
    });
    h.findConnection.mockResolvedValue(connection());
    expect(
      await runSpendFetch("conn1", { now }, deps({ listAdAccounts: vi.fn(async () => []) })),
    ).toEqual({ status: "blocked", blocked: "no_ad_account" });
    expect(h.updateConnection).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { spendBlocked: "no_ad_account" } }),
    );
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it("asks for a reconnect when Meta says the token is no good (190)", async () => {
    h.findConnection.mockResolvedValue(connection());
    const expired = new MetaGraphError({
      status: 400,
      code: 190,
      subcode: 463,
      message: "expired",
    });
    const out = await runSpendFetch(
      "conn1",
      { now },
      deps({ listAdAccounts: vi.fn(async () => Promise.reject(expired)) }),
    );
    expect(out).toEqual({ status: "blocked", blocked: "reconnect" });
  });

  it("throws on throttling so Inngest retries later, writing nothing", async () => {
    h.findConnection.mockResolvedValue(connection());
    const throttled = vi.fn(
      async () => new Response(JSON.stringify({ error: { code: 80000 } }), { status: 400 }),
    ) as unknown as typeof fetch;
    await expect(
      runSpendFetch("conn1", { now }, deps({ fetchImpl: throttled })),
    ).rejects.toBeInstanceOf(MetaSpendThrottledError);
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it("with several accounts, keeps every campaign's spend and maps campaigns to Pages", async () => {
    h.findConnection.mockResolvedValue(connection());
    const fetchImpl = vi.fn(async (url: string) =>
      ok({
        data: String(url).includes("act_1")
          ? [insightsRow("ours_no_leads", "2026-12-15", "10.00")]
          : [insightsRow("other-client", "2026-12-15", "99.00")],
      }),
    ) as unknown as typeof fetch;
    const lookupCampaignPages = vi.fn(async (ids: string[]) =>
      ids.map((campaignId) => ({
        campaignId,
        adAccountId: campaignId === "other-client" ? "act_2" : "act_1",
        pageIds: campaignId === "other-client" ? ["p_other"] : ["p1"],
      })),
    );
    const out = await runSpendFetch(
      "conn1",
      { now },
      deps({
        fetchImpl,
        lookupCampaignPages,
        listAdAccounts: vi.fn(async () => [
          { id: "act_2", name: "Agency other" },
          { id: "act_1", name: "Ridgeline" },
        ]),
      }),
    );
    expect(out).toMatchObject({ status: "fetched", rows: 2, accounts: 2 });
    const created = h.createSpend.mock.calls[0]![0] as {
      data: Array<{ campaignId: string; adAccountId: string }>;
    };
    expect(created.data.map((r) => [r.campaignId, r.adAccountId])).toEqual([
      ["ours_no_leads", "act_1"],
      ["other-client", "act_2"],
    ]);
    const pages = h.createPages.mock.calls[0]![0] as { data: Array<{ pageIds: string[] }> };
    expect(pages.data.map((p) => p.pageIds)).toEqual([["p1"], ["p_other"]]);
    // Several accounts: no single account to assume every campaign is ours.
    expect(h.updateConnection).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ adAccountId: null }) }),
    );
  });

  it("an account that failed keeps its rows; only accounts read now are replaced", async () => {
    h.findConnection.mockResolvedValue(connection());
    const fetchImpl = vi.fn(async (url: string) =>
      String(url).includes("act_2")
        ? new Response(JSON.stringify({ error: { code: 200, message: "no" } }), { status: 403 })
        : ok({ data: [insightsRow("c1", "2026-12-15", "10.00")] }),
    ) as unknown as typeof fetch;
    await runSpendFetch(
      "conn1",
      { now },
      deps({
        fetchImpl,
        listAdAccounts: vi.fn(async () => [
          { id: "act_1", name: null },
          { id: "act_2", name: null },
        ]),
      }),
    );
    expect(h.deleteSpend).toHaveBeenCalledWith({
      where: expect.objectContaining({
        OR: [{ adAccountId: { in: ["act_1"] } }, { adAccountId: null }],
      }),
    });
  });

  it("with more than five accounts, reads the ones running this Page's campaigns first", async () => {
    h.findConnection.mockResolvedValue(connection());
    // The cache says act_8 runs a campaign for this Page; a lead came from c_lead (act_9).
    h.findPages.mockResolvedValueOnce([
      { campaignId: "c_cached", adAccountId: "act_8", pageIds: ["p1"], fetchedAt: now },
      { campaignId: "c_elsewhere", adAccountId: "act_1", pageIds: ["p_other"], fetchedAt: now },
    ]);
    h.findReceipts.mockResolvedValue([{ campaignId: "c_lead" }]);
    const lookupCampaignPages = vi.fn(async (ids: string[]) =>
      ids.map((campaignId) => ({
        campaignId,
        adAccountId: campaignId === "c_lead" ? "act_9" : "act_1",
        pageIds: ["p1"],
      })),
    );
    const fetchImpl = vi.fn(async () => ok({ data: [] })) as unknown as typeof fetch;
    await runSpendFetch(
      "conn1",
      { now },
      deps({
        fetchImpl,
        lookupCampaignPages,
        listAdAccounts: vi.fn(async () =>
          ["act_1", "act_2", "act_3", "act_4", "act_5", "act_6", "act_7", "act_8", "act_9"].map(
            (id) => ({ id, name: null }),
          ),
        ),
      }),
    );
    expect(lookupCampaignPages).toHaveBeenCalledWith(["c_lead"], "user-token");
    const read = (fetchImpl as unknown as { mock: { calls: unknown[][] } }).mock.calls.map(
      (c) => String(c[0]).match(/act_\d/)![0],
    );
    expect(read).toEqual(["act_8", "act_9", "act_1", "act_2", "act_3"]);
  });

  it("skips a connection that isn't active", async () => {
    h.findConnection.mockResolvedValue(connection({ status: "needs_reconnect" }));
    expect(await runSpendFetch("conn1", { now }, deps())).toEqual({
      status: "skipped",
      reason: "not_active",
    });
  });
});
