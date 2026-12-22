// @vitest-environment node

import { describe, expect, it, vi } from "vitest";

import { MetaGraphError } from "@/records/lib/meta/connect/graph";
import { META_GRAPH_BASE } from "@/records/lib/meta/graph-version";
import {
  adAccountNode,
  fetchCampaignSpend,
  fetchCampaignSpendSplitting,
  MetaSpendThrottledError,
  MetaSpendTooMuchDataError,
  spendToHundredths,
} from "@/records/lib/meta/ads/insights";

const ok = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
const fail = (status: number, code: number) =>
  new Response(JSON.stringify({ error: { code, message: "nope" } }), { status });

describe("spendToHundredths", () => {
  it("parses Meta's decimal strings without float error", () => {
    expect(spendToHundredths("12.34")).toBe(1234);
    expect(spendToHundredths("1.005")).toBe(101);
    expect(spendToHundredths("0.5")).toBe(50);
    expect(spendToHundredths("1234")).toBe(123400);
    expect(spendToHundredths(7.1)).toBe(710);
  });

  it("refuses anything that isn't a plain non-negative decimal", () => {
    expect(spendToHundredths("-1")).toBeNull();
    expect(spendToHundredths("1e3")).toBeNull();
    expect(spendToHundredths("")).toBeNull();
    expect(spendToHundredths(null)).toBeNull();
  });
});

describe("adAccountNode", () => {
  it("adds act_ once", () => {
    expect(adAccountNode("123")).toBe("act_123");
    expect(adAccountNode("act_123")).toBe("act_123");
  });
});

describe("fetchCampaignSpend", () => {
  it("asks once per page: campaign level, daily, split by platform, in the window", async () => {
    const fetchImpl = vi.fn(async () =>
      ok({
        data: [
          {
            campaign_id: "c1",
            campaign_name: "Fall cleanup Dunwoody",
            spend: "18.40",
            account_currency: "usd",
            date_start: "2026-11-02",
            date_stop: "2026-11-02",
            publisher_platform: "facebook",
          },
          {
            campaign_id: "c1",
            campaign_name: "Fall cleanup Dunwoody",
            spend: "6.10",
            account_currency: "USD",
            date_start: "2026-11-02",
            date_stop: "2026-11-02",
            publisher_platform: "instagram",
          },
          // Unreadable rows are dropped, never guessed.
          { campaign_id: "c2", spend: "abc", account_currency: "USD", date_start: "2026-11-02" },
        ],
      }),
    );
    const rows = await fetchCampaignSpend(
      { adAccountId: "act_9", userToken: "tok", since: "2026-11-01", until: "2026-11-03" },
      fetchImpl as unknown as typeof fetch,
    );
    expect(rows).toEqual([
      {
        campaignId: "c1",
        campaignName: "Fall cleanup Dunwoody",
        day: "2026-11-02",
        platform: "facebook",
        spendCents: 1840,
        currency: "USD",
      },
      {
        campaignId: "c1",
        campaignName: "Fall cleanup Dunwoody",
        day: "2026-11-02",
        platform: "instagram",
        spendCents: 610,
        currency: "USD",
      },
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const url = new URL(String((fetchImpl.mock.calls[0] as unknown[])[0]));
    expect(`${url.origin}${url.pathname}`).toBe(`${META_GRAPH_BASE}/act_9/insights`);
    expect(url.searchParams.get("level")).toBe("campaign");
    expect(url.searchParams.get("time_increment")).toBe("1");
    expect(url.searchParams.get("breakdowns")).toBe("publisher_platform");
    expect(JSON.parse(url.searchParams.get("time_range")!)).toEqual({
      since: "2026-11-01",
      until: "2026-11-03",
    });
    expect(url.searchParams.get("fields")).toContain("spend");
    expect(url.searchParams.get("fields")).toContain("account_currency");
  });

  it("follows Meta's paging with the after cursor", async () => {
    const row = (id: string) => ({
      campaign_id: id,
      spend: "1.00",
      account_currency: "CAD",
      date_start: "2026-11-02",
      publisher_platform: "facebook",
    });
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        ok({ data: [row("c1")], paging: { cursors: { after: "AFTER1" }, next: "https://x" } }),
      )
      .mockResolvedValueOnce(ok({ data: [row("c2")], paging: { cursors: { after: "AFTER2" } } }));
    const rows = await fetchCampaignSpend(
      { adAccountId: "9", userToken: "tok", since: "2026-11-01", until: "2026-11-03" },
      fetchImpl as unknown as typeof fetch,
    );
    expect(rows.map((r) => r.campaignId)).toEqual(["c1", "c2"]);
    expect(rows[0]!.currency).toBe("CAD");
    const second = new URL(String(fetchImpl.mock.calls[1]![0]));
    expect(second.searchParams.get("after")).toBe("AFTER1");
  });

  it("turns Meta's throttling (Ads Insights 80000, app 4, HTTP 429) into a retry", async () => {
    for (const res of [fail(400, 80000), fail(400, 4), fail(429, 0)]) {
      await expect(
        fetchCampaignSpend(
          { adAccountId: "9", userToken: "tok", since: "2026-11-01", until: "2026-11-03" },
          (async () => res) as unknown as typeof fetch,
        ),
      ).rejects.toBeInstanceOf(MetaSpendThrottledError);
    }
  });

  it("passes other errors through", async () => {
    await expect(
      fetchCampaignSpend(
        { adAccountId: "9", userToken: "tok", since: "2026-11-01", until: "2026-11-03" },
        (async () => fail(400, 190)) as unknown as typeof fetch,
      ),
    ).rejects.toBeInstanceOf(MetaGraphError);
  });
});

describe("fetchCampaignSpendSplitting", () => {
  const tooMuch = () =>
    new Response(
      JSON.stringify({ error: { code: 100, error_subcode: 1487534, message: "too much" } }),
      { status: 400 },
    );
  const rangeOf = (url: string) =>
    JSON.parse(new URL(url).searchParams.get("time_range")!) as { since: string; until: string };

  it("makes one call when the window fits", async () => {
    const fetchImpl = vi.fn(async () => ok({ data: [] }));
    await fetchCampaignSpendSplitting(
      { adAccountId: "9", userToken: "tok", since: "2026-11-01", until: "2026-11-28" },
      fetchImpl as unknown as typeof fetch,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("halves the window on too much data, down to the days that fit", async () => {
    const asked: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      const { since, until } = rangeOf(url);
      asked.push(`${since}..${until}`);
      if (since !== until && since <= "2026-11-02" && until >= "2026-11-02") return tooMuch();
      return ok({
        data: [
          {
            campaign_id: "c1",
            spend: "1.00",
            account_currency: "USD",
            date_start: since,
            publisher_platform: "facebook",
          },
        ],
      });
    });
    const rows = await fetchCampaignSpendSplitting(
      { adAccountId: "9", userToken: "tok", since: "2026-11-01", until: "2026-11-04" },
      fetchImpl as unknown as typeof fetch,
    );
    expect(asked).toEqual([
      "2026-11-01..2026-11-04",
      "2026-11-01..2026-11-02",
      "2026-11-01..2026-11-01",
      "2026-11-02..2026-11-02",
      "2026-11-03..2026-11-04",
    ]);
    expect(rows.map((r) => r.day)).toEqual(["2026-11-01", "2026-11-02", "2026-11-03"]);
  });

  it("gives up with MetaSpendTooMuchDataError when one day is still too much", async () => {
    const fetchImpl = vi.fn(async () => tooMuch());
    await expect(
      fetchCampaignSpendSplitting(
        { adAccountId: "9", userToken: "tok", since: "2026-11-01", until: "2026-11-02" },
        fetchImpl as unknown as typeof fetch,
      ),
    ).rejects.toBeInstanceOf(MetaSpendTooMuchDataError);
    // The whole window, then the first day alone: no point asking for the rest.
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("passes other errors through without splitting", async () => {
    const fetchImpl = vi.fn(async () => fail(400, 100));
    await expect(
      fetchCampaignSpendSplitting(
        { adAccountId: "9", userToken: "tok", since: "2026-11-01", until: "2026-11-02" },
        fetchImpl as unknown as typeof fetch,
      ),
    ).rejects.toBeInstanceOf(MetaGraphError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
