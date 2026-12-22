// @vitest-environment node

import { describe, expect, it, vi } from "vitest";

import { MetaGraphError } from "@/records/lib/meta/connect/graph";
import { assessConnection, reasonFromGraphError } from "@/records/lib/meta/health/assess";
import type { DebuggedToken } from "@/records/lib/meta/health/graph-health";

const app = { appId: "111", appSecret: "s", configId: "c" };
const now = new Date("2026-11-29T15:00:00Z");
const ALL = [
  "leads_retrieval",
  "pages_manage_metadata",
  "pages_show_list",
  "pages_manage_ads",
  "pages_read_engagement",
];

const token = (over: Partial<DebuggedToken> = {}): DebuggedToken => ({
  isValid: true,
  expiresAt: null,
  dataAccessExpiresAt: new Date("2027-01-15T00:00:00Z"),
  scopes: ALL,
  granularScopes: [],
  userId: "u1",
  errorCode: null,
  errorSubcode: null,
  ...over,
});

const graphErr = (status: number, code: number | null, subcode: number | null = null) =>
  new MetaGraphError({ status, code, subcode, message: "" });

const deps = (over: Record<string, unknown> = {}) => ({
  debugToken: vi.fn(async () => token()),
  readPage: vi.fn(async () => ({ id: "p1", name: "Ridgeline" })),
  isSubscribed: vi.fn(async () => true),
  subscribe: vi.fn(async () => true),
  ...over,
});

const run = (d: ReturnType<typeof deps>) =>
  assessConnection({ pageId: "p1", pageToken: "t", app, now }, d as never);

describe("assessConnection", () => {
  it("is ok and leaves a subscribed Page alone", async () => {
    const d = deps();
    const out = await run(d);
    expect(out).toMatchObject({ kind: "ok", resubscribed: false, subscribeError: null });
    expect(d.subscribe).not.toHaveBeenCalled();
  });

  it("subscribes an unsubscribed Page again, silently", async () => {
    const d = deps({ isSubscribed: vi.fn(async () => false) });
    expect(await run(d)).toMatchObject({ kind: "ok", resubscribed: true });
    expect(d.subscribe).toHaveBeenCalledWith("p1", "t");
  });

  it("never stops a connection because subscribing failed (the pull still brings leads)", async () => {
    const d = deps({
      isSubscribed: vi.fn(async () => false),
      subscribe: vi.fn(async () => {
        throw graphErr(403, 200);
      }),
    });
    const out = await run(d);
    expect(out.kind).toBe("ok");
    expect(out).toMatchObject({ subscribeError: expect.stringContaining("code 200") });
  });

  it.each([
    [token({ isValid: false, errorCode: 190, errorSubcode: 460 }), "signed_out"],
    [token({ isValid: false, errorCode: 190, errorSubcode: 458 }), "app_removed"],
    [token({ dataAccessExpiresAt: new Date("2026-11-28T00:00:00Z") }), "data_access_expired"],
    [token({ scopes: ALL.filter((s) => s !== "leads_retrieval") }), "permission_missing"],
    [
      token({ granularScopes: [{ scope: "pages_show_list", targetIds: ["other"] }] }),
      "page_access_lost",
    ],
  ])("stops for %#", async (t, reason) => {
    expect(await run(deps({ debugToken: vi.fn(async () => t) }))).toMatchObject({
      kind: "broken",
      reason,
    });
  });

  it("is unknown when Meta doesn't answer debug_token (no alert on a bad day)", async () => {
    const out = await run(
      deps({
        debugToken: vi.fn(async () => {
          throw graphErr(503, null);
        }),
      }),
    );
    expect(out.kind).toBe("unknown");
  });

  it("reads a refused Page as lost access (suspect on a plain 4xx), and a 5xx as unknown", async () => {
    expect(
      await run(
        deps({
          readPage: vi.fn(async () => {
            throw graphErr(400, 100);
          }),
        }),
      ),
    ).toMatchObject({ kind: "suspect", reason: "page_access_lost" });
    expect(
      await run(
        deps({
          readPage: vi.fn(async () => {
            throw graphErr(403, 10);
          }),
        }),
      ),
    ).toMatchObject({ kind: "broken", reason: "page_access_lost" });
    expect(
      (
        await run(
          deps({
            readPage: vi.fn(async () => {
              throw graphErr(400, 1);
            }),
          }),
        )
      ).kind,
    ).toBe("unknown");
    expect(
      (
        await run(
          deps({
            readPage: vi.fn(async () => {
              throw graphErr(500, 1);
            }),
          }),
        )
      ).kind,
    ).toBe("unknown");
  });

  it("skips debug_token and subscriptions when the app isn't configured", async () => {
    const d = deps();
    const out = await assessConnection(
      { pageId: "p1", pageToken: "t", app: null, now },
      d as never,
    );
    expect(out.kind).toBe("ok");
    expect(d.debugToken).not.toHaveBeenCalled();
    expect(d.isSubscribed).not.toHaveBeenCalled();
  });
});

describe("reasonFromGraphError", () => {
  it("maps Meta's codes, and says nothing about throttling or outages", () => {
    expect(reasonFromGraphError(graphErr(400, 190, 463))).toBe("signed_out");
    expect(reasonFromGraphError(graphErr(400, 190, 458))).toBe("app_removed");
    expect(reasonFromGraphError(graphErr(403, 10))).toBe("page_access_lost");
    expect(reasonFromGraphError(graphErr(400, 17))).toBeNull();
    expect(reasonFromGraphError(graphErr(500, 1))).toBeNull();
    expect(reasonFromGraphError(new Error("x"))).toBeNull();
  });
});
