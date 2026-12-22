// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  readVillagePageId,
  resetVillagePageIdWarning,
  resolveLeadgenRoute,
  routeLeadgenChange,
  type RoutableConnection,
} from "@/records/lib/meta/route-leadgen";

const connection = (overrides: Partial<RoutableConnection> = {}): RoutableConnection => ({
  id: "conn_1",
  providerProfileId: "biz",
  status: "active",
  tokenCiphertext: "cipher",
  textingMode: "all",
  ...overrides,
});

describe("routeLeadgenChange", () => {
  it("sends every Page to the env account while META_VILLAGE_PAGE_ID is unset", () => {
    expect(routeLeadgenChange({ pageId: "any" }, null)).toEqual({ kind: "village" });
    expect(routeLeadgenChange({ pageId: null }, null)).toEqual({ kind: "village" });
  });

  it("routes Village's own Page and ignores the rest once it is set", () => {
    expect(routeLeadgenChange({ pageId: "123" }, "123")).toEqual({ kind: "village" });
    expect(routeLeadgenChange({ pageId: "456" }, "123")).toEqual({
      kind: "ignored",
      reason: "other_page",
      connectionId: null,
    });
    expect(routeLeadgenChange({ pageId: null }, "123")).toEqual({
      kind: "ignored",
      reason: "no_page_id",
      connectionId: null,
    });
  });
});

describe("readVillagePageId", () => {
  afterEach(() => {
    delete process.env.META_VILLAGE_PAGE_ID;
    resetVillagePageIdWarning();
  });

  it("trims the env var", () => {
    process.env.META_VILLAGE_PAGE_ID = " 123 ";
    expect(readVillagePageId()).toBe("123");
  });

  it("logs once that it is unset", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(readVillagePageId()).toBeNull();
    expect(readVillagePageId()).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain("META_VILLAGE_PAGE_ID is not set");
    warn.mockRestore();
  });
});

describe("resolveLeadgenRoute", () => {
  const deps = (found: RoutableConnection | null | Error, decrypt = (c: string) => `tok:${c}`) => ({
    findConnection: vi.fn(async () => {
      if (found instanceof Error) throw found;
      return found;
    }),
    decryptToken: vi.fn(decrypt),
  });

  it("uses an active connection first, with its token and texting mode", async () => {
    const d = deps(connection({ textingMode: "checkbox" }));
    expect(await resolveLeadgenRoute({ pageId: "123" }, "123", d)).toEqual({
      kind: "connection",
      config: {
        pageAccessToken: "tok:cipher",
        providerProfileId: "biz",
        connectionId: "conn_1",
        textingMode: "checkbox",
      },
    });
  });

  it("falls back to the env routing when the Page has no connection", async () => {
    expect(await resolveLeadgenRoute({ pageId: "123" }, "123", deps(null))).toEqual({
      kind: "village",
    });
    expect(await resolveLeadgenRoute({ pageId: "456" }, "123", deps(null))).toEqual({
      kind: "ignored",
      reason: "other_page",
      connectionId: null,
    });
    expect(await resolveLeadgenRoute({ pageId: "456" }, null, deps(null))).toEqual({
      kind: "village",
    });
  });

  it("skips the lookup when the change names no Page", async () => {
    const d = deps(connection());
    expect(await resolveLeadgenRoute({ pageId: null }, "123", d)).toEqual({
      kind: "ignored",
      reason: "no_page_id",
      connectionId: null,
    });
    expect(d.findConnection).not.toHaveBeenCalled();
  });

  it("ignores a connection that is not active", async () => {
    for (const status of ["needs_reconnect", "disconnected"] as const) {
      expect(
        await resolveLeadgenRoute({ pageId: "123" }, "123", deps(connection({ status }))),
      ).toEqual({ kind: "ignored", reason: "connection_not_active", connectionId: "conn_1" });
    }
  });

  it("treats a failed lookup as no connection, so Village's own Page still delivers", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = deps(Object.assign(new Error("relation does not exist"), { code: "P2021" }));
    expect(await resolveLeadgenRoute({ pageId: "123" }, "123", failing)).toEqual({
      kind: "village",
    });
    expect(await resolveLeadgenRoute({ pageId: "456" }, "123", failing)).toEqual({
      kind: "ignored",
      reason: "other_page",
      connectionId: null,
    });
    expect(await resolveLeadgenRoute({ pageId: "456" }, null, failing)).toEqual({
      kind: "village",
    });
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("defers a connected Page's lead when the token can't be read, without leaking it", async () => {
    const route = await resolveLeadgenRoute(
      { pageId: "123" },
      null,
      deps(connection(), () => {
        throw new Error("META_TOKEN_KEY is not set");
      }),
    );
    expect(route).toEqual({
      kind: "deferred",
      connectionId: "conn_1",
      reason: "token: META_TOKEN_KEY is not set",
    });
  });
});
