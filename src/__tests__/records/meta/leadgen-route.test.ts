// @vitest-environment node

import { createHmac } from "node:crypto";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const processMetaLead = vi.fn();
const readMetaLeadAdsConfig = vi.fn();
vi.mock("@/records/lib/meta/process-lead-ad", () => ({ processMetaLead, readMetaLeadAdsConfig }));
const findPageConnection = vi.fn();
const markPageConnectionError = vi.fn();
vi.mock("@/records/lib/meta/find-page-connection", () => ({
  findPageConnection,
  markPageConnectionError,
}));
const recordMetaLeadReceipt = vi.fn();
vi.mock("@/records/lib/meta/lead-receipts", () => ({ recordMetaLeadReceipt }));
const decryptMetaToken = vi.fn();
vi.mock("@/records/lib/meta/token-crypto", () => ({ decryptMetaToken }));

const SECRET = "app-secret";
const URL_BASE = "http://localhost/api/meta/leadgen";

function signedPost(body: unknown, secret = SECRET) {
  const raw = JSON.stringify(body);
  return new NextRequest(URL_BASE, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`,
    },
    body: raw,
  });
}

const leadBody = {
  object: "page",
  entry: [{ id: "page_1", changes: [{ field: "leadgen", value: { leadgen_id: "lg_1" } }] }],
};

describe("/api/meta/leadgen", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.META_APP_SECRET = SECRET;
    process.env.META_LEADGEN_VERIFY_TOKEN = "verify-me";
    delete process.env.META_VILLAGE_PAGE_ID;
    readMetaLeadAdsConfig.mockReturnValue({
      pageAccessToken: "t",
      providerProfileId: "p",
      connectionId: null,
      textingMode: "all",
    });
    findPageConnection.mockResolvedValue(null);
    decryptMetaToken.mockImplementation((c: string) => `plain:${c}`);
    processMetaLead.mockResolvedValue({ status: "delivered", leadId: "lead_1" });
  });

  it("answers Meta's subscription handshake", async () => {
    const { GET } = await import("@/app/api/meta/leadgen/route");
    const ok = await GET(
      new NextRequest(`${URL_BASE}?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=42`),
    );
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("42");

    const bad = await GET(
      new NextRequest(`${URL_BASE}?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=42`),
    );
    expect(bad.status).toBe(403);
  });

  it("rejects an unsigned or wrongly signed body", async () => {
    const { POST } = await import("@/app/api/meta/leadgen/route");
    const res = await POST(signedPost(leadBody, "not-the-secret"));
    expect(res.status).toBe(401);
    expect(processMetaLead).not.toHaveBeenCalled();
  });

  it("returns 503 when the app secret is not set", async () => {
    delete process.env.META_APP_SECRET;
    const { POST } = await import("@/app/api/meta/leadgen/route");
    expect((await POST(signedPost(leadBody))).status).toBe(503);
  });

  it("processes each lead and returns 200", async () => {
    const { POST } = await import("@/app/api/meta/leadgen/route");
    const res = await POST(signedPost(leadBody));
    expect(res.status).toBe(200);
    expect(processMetaLead).toHaveBeenCalledWith(
      { leadgenId: "lg_1", pageId: "page_1", formId: null, adId: null },
      { pageAccessToken: "t", providerProfileId: "p", connectionId: null, textingMode: "all" },
    );
  });

  it("delivers a lead for Village's own Page when META_VILLAGE_PAGE_ID is set", async () => {
    process.env.META_VILLAGE_PAGE_ID = "page_1";
    const { POST } = await import("@/app/api/meta/leadgen/route");
    const res = await POST(signedPost(leadBody));
    expect(res.status).toBe(200);
    expect(processMetaLead).toHaveBeenCalledTimes(1);
  });

  it("logs and ignores another Page's lead with a 200, without needing env config", async () => {
    process.env.META_VILLAGE_PAGE_ID = "village_page";
    readMetaLeadAdsConfig.mockReturnValue(null);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("@/app/api/meta/leadgen/route");
    const res = await POST(signedPost(leadBody));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, outcomes: ["ignored"] });
    expect(processMetaLead).not.toHaveBeenCalled();
    // Error level, naming the configured id, so a wrong META_VILLAGE_PAGE_ID shows up.
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("ignored"),
      expect.objectContaining({
        leadgenId: "lg_1",
        pageId: "page_1",
        configuredVillagePageId: "village_page",
        reason: "other_page",
      }),
    );
    error.mockRestore();
  });

  it("delivers only the Village Page's leads from a mixed batch", async () => {
    process.env.META_VILLAGE_PAGE_ID = "village_page";
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("@/app/api/meta/leadgen/route");
    const res = await POST(
      signedPost({
        object: "page",
        entry: [
          { id: "page_1", changes: [{ field: "leadgen", value: { leadgen_id: "lg_1" } }] },
          {
            id: "village_page",
            changes: [{ field: "leadgen", value: { leadgen_id: "lg_2", page_id: "village_page" } }],
          },
        ],
      }),
    );
    expect(await res.json()).toEqual({ ok: true, outcomes: ["ignored", "delivered"] });
    expect(processMetaLead).toHaveBeenCalledTimes(1);
    expect(processMetaLead.mock.calls[0]![0].leadgenId).toBe("lg_2");
    error.mockRestore();
  });

  it("acks non-lead page events without looking up config", async () => {
    const { POST } = await import("@/app/api/meta/leadgen/route");
    const res = await POST(
      signedPost({ object: "page", entry: [{ changes: [{ field: "feed" }] }] }),
    );
    expect(res.status).toBe(200);
    expect(readMetaLeadAdsConfig).not.toHaveBeenCalled();
  });

  it("returns 503 for a lead when delivery is not configured, so Meta retries", async () => {
    readMetaLeadAdsConfig.mockReturnValue(null);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("@/app/api/meta/leadgen/route");
    expect((await POST(signedPost(leadBody))).status).toBe(503);
    spy.mockRestore();
  });

  it("returns 500 when a lead should be retried", async () => {
    processMetaLead.mockResolvedValue({ status: "retry_later", reason: "graph 503" });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("@/app/api/meta/leadgen/route");
    expect((await POST(signedPost(leadBody))).status).toBe(500);
    spy.mockRestore();
  });

  it("routes a Page with an active connection to that business, ahead of the env", async () => {
    process.env.META_VILLAGE_PAGE_ID = "page_1";
    findPageConnection.mockResolvedValue({
      id: "conn_1",
      providerProfileId: "biz",
      status: "active",
      tokenCiphertext: "v1.x.y.z",
      textingMode: "checkbox",
    });
    const { POST } = await import("@/app/api/meta/leadgen/route");
    const res = await POST(signedPost(leadBody));
    expect(res.status).toBe(200);
    expect(findPageConnection).toHaveBeenCalledWith("page_1");
    expect(processMetaLead.mock.calls[0]![1]).toEqual({
      pageAccessToken: "plain:v1.x.y.z",
      providerProfileId: "biz",
      connectionId: "conn_1",
      textingMode: "checkbox",
    });
    expect(readMetaLeadAdsConfig).not.toHaveBeenCalled();
  });

  it("ignores a Page whose connection is not active", async () => {
    findPageConnection.mockResolvedValue({
      id: "conn_1",
      providerProfileId: "biz",
      status: "needs_reconnect",
      tokenCiphertext: "v1.x.y.z",
      textingMode: "all",
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { POST } = await import("@/app/api/meta/leadgen/route");
    const res = await POST(signedPost(leadBody));
    expect(await res.json()).toEqual({ ok: true, outcomes: ["ignored"] });
    expect(processMetaLead).not.toHaveBeenCalled();
    expect(recordMetaLeadReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: "conn_1" }),
    );
    warn.mockRestore();
  });

  it("delivers Village's own lead on env config when the connection lookup fails", async () => {
    process.env.META_VILLAGE_PAGE_ID = "page_1";
    findPageConnection.mockRejectedValue(
      Object.assign(new Error("The table meta_page_connections does not exist"), { code: "P2021" }),
    );
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("@/app/api/meta/leadgen/route");
    const res = await POST(signedPost(leadBody));
    expect(res.status).toBe(200);
    expect(processMetaLead.mock.calls[0]![1]).toMatchObject({ providerProfileId: "p" });
    error.mockRestore();
  });

  it("answers 200 and notes the error when a connected Page's token can't be read", async () => {
    findPageConnection.mockResolvedValue({
      id: "conn_1",
      providerProfileId: "biz",
      status: "active",
      tokenCiphertext: "v1.x.y.z",
      textingMode: "all",
    });
    decryptMetaToken.mockImplementation(() => {
      throw new Error("META_TOKEN_KEY is not set");
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("@/app/api/meta/leadgen/route");
    const res = await POST(signedPost(leadBody));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, outcomes: ["deferred"] });
    expect(processMetaLead).not.toHaveBeenCalled();
    expect(markPageConnectionError).toHaveBeenCalledWith(
      "conn_1",
      "token: META_TOKEN_KEY is not set",
    );
    expect(recordMetaLeadReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ lead: null, connectionId: "conn_1", isTest: false }),
    );
    error.mockRestore();
  });

  it("writes a receipt for an ignored lead too", async () => {
    process.env.META_VILLAGE_PAGE_ID = "village_page";
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { POST } = await import("@/app/api/meta/leadgen/route");
    await POST(signedPost(leadBody));
    expect(recordMetaLeadReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        change: expect.objectContaining({ leadgenId: "lg_1", pageId: "page_1" }),
        lead: null,
        connectionId: null,
      }),
    );
    error.mockRestore();
  });
});
