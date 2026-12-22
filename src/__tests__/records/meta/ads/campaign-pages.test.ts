// @vitest-environment node

import { describe, expect, it, vi } from "vitest";

import { fetchCampaignPages, pageIdsOfCampaign } from "@/records/lib/meta/ads/campaign-pages";
import { META_GRAPH_BASE } from "@/records/lib/meta/graph-version";

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const fail = (status: number, code: number) =>
  new Response(JSON.stringify({ error: { code, message: "nope" } }), { status });

const campaign = (account: string, pageId: string) => ({
  id: "x",
  account_id: account,
  adsets: { data: [{ promoted_object: { page_id: pageId } }] },
  ads: { data: [] },
});

describe("pageIdsOfCampaign", () => {
  it("reads the Page from ad sets and every creative field that names one", () => {
    expect(
      pageIdsOfCampaign({
        adsets: { data: [{ promoted_object: { page_id: "111" } }, { promoted_object: {} }] },
        ads: {
          data: [
            { creative: { actor_id: "222" } },
            { creative: { object_story_spec: { page_id: "333" } } },
            { creative: { effective_object_story_id: "444_98765" } },
            { creative: { effective_object_story_id: "not-a-post" } },
            {},
          ],
        },
      }),
    ).toEqual(["111", "222", "333", "444"]);
    expect(pageIdsOfCampaign({})).toEqual([]);
  });
});

describe("fetchCampaignPages", () => {
  it("asks 50 campaigns per multi-id call on the pinned Graph version", async () => {
    const ids = Array.from({ length: 51 }, (_, i) => String(1000 + i));
    const fetchImpl = vi.fn(async (url: string) => {
      const asked = new URL(url).searchParams.get("ids")!.split(",");
      return ok(Object.fromEntries(asked.map((id) => [id, campaign("77", "p1")])));
    });
    const out = await fetchCampaignPages(ids, "tok", fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const first = new URL(String(fetchImpl.mock.calls[0]![0]));
    expect(first.origin + first.pathname).toBe(`${META_GRAPH_BASE}/`);
    expect(first.searchParams.get("ids")!.split(",")).toHaveLength(50);
    expect(first.searchParams.get("fields")).toContain("promoted_object");
    expect(first.searchParams.get("fields")).toContain("effective_object_story_id");
    expect(out).toHaveLength(51);
    expect(out[0]).toEqual({ campaignId: "1000", adAccountId: "act_77", pageIds: [] });
  });

  it("asks one at a time when Meta refuses the batch, leaving out the unreadable one", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      const asked = new URL(url).searchParams.get("ids")!;
      if (asked.includes(",") || asked === "2") return fail(400, 100);
      return ok({ [asked]: campaign("77", "555") });
    });
    const out = await fetchCampaignPages(
      ["1", "2", "3"],
      "tok",
      fetchImpl as unknown as typeof fetch,
    );
    expect(out.map((c) => [c.campaignId, c.pageIds])).toEqual([
      ["1", ["555"]],
      ["3", ["555"]],
    ]);
  });

  it("stops with what it has when Meta throttles", async () => {
    const fetchImpl = vi.fn(async () => fail(400, 80000));
    expect(await fetchCampaignPages(["1"], "tok", fetchImpl as unknown as typeof fetch)).toEqual(
      [],
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
