// @vitest-environment node

import { describe, expect, it, vi } from "vitest";

import {
  appAccessToken,
  debugMetaToken,
  isSubscribedToLeadgen,
  listFormLeadsSince,
} from "@/records/lib/meta/health/graph-health";
import { META_GRAPH_VERSION } from "@/records/lib/meta/graph-version";

const app = { appId: "111", appSecret: "shh" };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("debugMetaToken", () => {
  it("reads validity, both expiries, scopes and granular targets with an app token", async () => {
    const fetchImpl = vi.fn(async (_url: string) =>
      json({
        data: {
          is_valid: true,
          expires_at: 0,
          data_access_expires_at: 1767225600,
          scopes: ["leads_retrieval", "PAGES_SHOW_LIST"],
          granular_scopes: [
            { scope: "pages_show_list", target_ids: ["p1"] },
            { scope: "ads_read" },
          ],
          user_id: "u1",
        },
      }),
    );
    const token = await debugMetaToken("page-token", app, fetchImpl as unknown as typeof fetch);
    expect(token.isValid).toBe(true);
    expect(token.expiresAt).toBeNull();
    expect(token.dataAccessExpiresAt?.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(token.scopes).toEqual(["leads_retrieval", "pages_show_list"]);
    expect(token.granularScopes).toEqual([
      { scope: "pages_show_list", targetIds: ["p1"] },
      { scope: "ads_read", targetIds: null },
    ]);
    const url = String(fetchImpl.mock.calls[0]![0]);
    expect(url).toContain(`graph.facebook.com/${META_GRAPH_VERSION}/debug_token?`);
    expect(url).toContain("input_token=page-token");
    expect(url).toContain(`access_token=${encodeURIComponent(appAccessToken(app))}`);
  });

  it("reads an invalid token's error code and subcode", async () => {
    const fetchImpl = vi.fn(async () =>
      json({ data: { is_valid: false, error: { code: 190, subcode: 460 } } }),
    );
    const token = await debugMetaToken("t", app, fetchImpl as unknown as typeof fetch);
    expect(token).toMatchObject({ isValid: false, errorCode: 190, errorSubcode: 460 });
  });
});

describe("isSubscribedToLeadgen", () => {
  it("finds Village's app by id with leadgen", async () => {
    const fetchImpl = vi.fn(async () =>
      json({
        data: [
          { id: "999", subscribed_fields: ["leadgen"] },
          { id: "111", subscribed_fields: ["leadgen", "feed"] },
        ],
      }),
    );
    await expect(
      isSubscribedToLeadgen("p1", "t", "111", fetchImpl as unknown as typeof fetch),
    ).resolves.toBe(true);
  });

  it("is false when Village is on the Page without leadgen, or not on it", async () => {
    const without = vi.fn(async () => json({ data: [{ id: "111", subscribed_fields: ["feed"] }] }));
    await expect(
      isSubscribedToLeadgen("p1", "t", "111", without as unknown as typeof fetch),
    ).resolves.toBe(false);
    const other = vi.fn(async () =>
      json({ data: [{ id: "999", subscribed_fields: ["leadgen"] }] }),
    );
    await expect(
      isSubscribedToLeadgen("p1", "t", "111", other as unknown as typeof fetch),
    ).resolves.toBe(false);
  });
});

describe("listFormLeadsSince", () => {
  it("filters on time_created after the window start and follows paging", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        json({
          data: [{ id: "l1", created_time: "2026-11-28T10:00:00+0000" }],
          paging: { cursors: { after: "c1" }, next: "https://next" },
        }),
      )
      .mockResolvedValueOnce(
        json({
          data: [{ id: "l2", created_time: "2026-11-27T09:00:00+0000" }],
          paging: { cursors: { after: "c2" } },
        }),
      );
    const since = new Date("2026-11-27T00:00:00Z");
    const leads = await listFormLeadsSince("f1", "t", since, fetchImpl as unknown as typeof fetch);
    expect(leads.map((l) => l.id)).toEqual(["l1", "l2"]);
    expect(leads[0]!.createdTime?.toISOString()).toBe("2026-11-28T10:00:00.000Z");
    const first = new URL(String(fetchImpl.mock.calls[0]![0]));
    expect(first.pathname).toBe(`/${META_GRAPH_VERSION}/f1/leads`);
    expect(JSON.parse(first.searchParams.get("filtering")!)).toEqual([
      {
        field: "time_created",
        operator: "GREATER_THAN",
        value: Math.floor(since.getTime() / 1000),
      },
    ]);
    expect(new URL(String(fetchImpl.mock.calls[1]![0])).searchParams.get("after")).toBe("c1");
  });

  it("drops leads from before the window even if Meta ignores the filter on a form", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        json({
          data: [
            { id: "new", created_time: "2026-11-28T10:00:00+0000" },
            { id: "untimed" },
            { id: "old", created_time: "2026-10-01T10:00:00+0000" },
          ],
          paging: { cursors: { after: "c1" }, next: "https://next" },
        }),
      )
      .mockResolvedValueOnce(
        json({
          data: [{ id: "older", created_time: "2026-09-01T10:00:00+0000" }],
          paging: { cursors: { after: "c2" }, next: "https://next2" },
        }),
      );
    const since = new Date("2026-11-27T00:00:00Z");
    const leads = await listFormLeadsSince("f1", "t", since, fetchImpl as unknown as typeof fetch);
    expect(leads.map((l) => l.id)).toEqual(["new"]);
    // A page with nothing new ends the walk instead of reading the whole history.
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
