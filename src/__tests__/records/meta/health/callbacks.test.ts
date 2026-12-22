// @vitest-environment node

import { createHmac } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  createRequest: vi.fn(),
  updateRequest: vi.fn(),
  findConnections: vi.fn(),
  deleteConnections: vi.fn(),
  updateEvents: vi.fn(),
  updateReceipts: vi.fn(),
  recordEvent: vi.fn(),
  revokeLinks: vi.fn(),
  mirror: vi.fn(),
  markStopped: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    metaDataDeletionRequest: { create: h.createRequest, update: h.updateRequest },
    metaPageConnection: { findMany: h.findConnections, deleteMany: h.deleteConnections },
    metaConnectionEvent: { updateMany: h.updateEvents },
    metaLeadReceipt: { updateMany: h.updateReceipts },
  },
}));
vi.mock("@/records/lib/meta/connect/events", () => ({ recordMetaConnectionEvent: h.recordEvent }));
vi.mock("@/records/lib/meta/connect/links", () => ({ revokeOpenConnectLinks: h.revokeLinks }));
vi.mock("@/records/lib/meta/health/lead-ads-events", () => ({
  mirrorLeadAdsEvent: h.mirror,
  metaDrawerUrl: () => "https://village.example.com/forms?metaConnect=open",
}));
vi.mock("@/records/lib/meta/health/stop", () => ({ markConnectionStopped: h.markStopped }));
vi.mock("@/records/lib/site-url", () => ({ getSiteUrl: () => "https://village.example.com" }));

import { POST as dataDeletion } from "@/app/api/meta/data-deletion/route";
import { POST as deauthorize } from "@/app/api/meta/deauthorize/route";
import { newConfirmationCode } from "@/records/lib/meta/data-deletion";

const SECRET = "app-secret";
const b64url = (buf: Buffer) =>
  buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const signed = (payload: Record<string, unknown>, secret = SECRET) => {
  const encoded = b64url(Buffer.from(JSON.stringify(payload)));
  return `${b64url(createHmac("sha256", secret).update(encoded).digest())}.${encoded}`;
};
const post = (url: string, signedRequest: string) =>
  new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ signed_request: signedRequest }).toString(),
  }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("META_APP_SECRET", SECRET);
  h.createRequest.mockResolvedValue({ id: "req1" });
  h.updateRequest.mockResolvedValue({});
  h.updateReceipts.mockResolvedValue({ count: 3 });
  h.mirror.mockResolvedValue(true);
});

describe("POST /api/meta/data-deletion", () => {
  it("deletes the person's connections and form answers, and answers Meta with a status URL and code", async () => {
    h.findConnections.mockResolvedValue([
      {
        id: "conn1",
        providerProfileId: "prov1",
        pageId: "p1",
        pageName: "Ridgeline Lawn & Wash",
        status: "active",
        connectedByKind: "link",
        connectedByName: "Sam Ortiz",
      },
    ]);
    const res = await dataDeletion(
      post(
        "https://x/api/meta/data-deletion",
        signed({ algorithm: "HMAC-SHA256", user_id: "fb_1" }),
      ),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string; confirmation_code: string };
    expect(body.confirmation_code).toMatch(/^[A-Z0-9]{12}$/);
    expect(body.url).toBe(`https://village.example.com/meta-deletion/${body.confirmation_code}`);

    expect(h.createRequest.mock.calls[0]![0].data.metaUserHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(h.createRequest.mock.calls[0]![0])).not.toContain("fb_1");
    expect(h.findConnections).toHaveBeenCalledWith(
      expect.objectContaining({ where: { metaUserId: "fb_1" } }),
    );
    expect(h.updateReceipts).toHaveBeenCalledWith({
      where: { connectionId: { in: ["conn1"] }, redactedAt: null },
      data: expect.objectContaining({ redactedAt: expect.any(Date) }),
    });
    expect(h.updateEvents).toHaveBeenCalledWith({
      where: { connectionId: { in: ["conn1"] } },
      data: { actorName: null },
    });
    expect(h.deleteConnections).toHaveBeenCalledWith({ where: { id: { in: ["conn1"] } } });
    expect(h.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "data_deleted", providerProfileId: "prov1" }),
    );
    // The owner hears leads stopped; the person who asked gets no email.
    expect(h.mirror).toHaveBeenCalledWith(
      "prov1",
      expect.objectContaining({ kind: "stopped", connectorEmailed: false }),
    );
    expect(h.updateRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "completed",
          connectionsRemoved: 1,
          receiptsRedacted: 3,
        }),
      }),
    );
  });

  it("completes with nothing to delete for someone Village never connected", async () => {
    h.findConnections.mockResolvedValue([]);
    const res = await dataDeletion(
      post("https://x", signed({ algorithm: "HMAC-SHA256", user_id: "fb_2" })),
    );
    expect(res.status).toBe(200);
    expect(h.deleteConnections).not.toHaveBeenCalled();
    expect(h.updateRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ connectionsRemoved: 0, receiptsRedacted: 0 }),
      }),
    );
  });

  it("rejects a request not signed with the app secret", async () => {
    const res = await dataDeletion(
      post("https://x", signed({ algorithm: "HMAC-SHA256", user_id: "fb_1" }, "nope")),
    );
    expect(res.status).toBe(400);
    expect(h.createRequest).not.toHaveBeenCalled();
  });
});

describe("POST /api/meta/deauthorize", () => {
  it("stops every active connection the person made, as app removed", async () => {
    h.findConnections.mockResolvedValue([{ id: "conn1" }, { id: "conn2" }]);
    h.markStopped.mockResolvedValue(true);
    const res = await deauthorize(
      post("https://x", signed({ algorithm: "HMAC-SHA256", user_id: "fb_1" })),
    );
    expect(await res.json()).toEqual({ ok: true, stopped: 2 });
    expect(h.findConnections).toHaveBeenCalledWith({
      where: { OR: [{ metaUserId: "fb_1" }], status: "active" },
      select: { id: true },
    });
    expect(h.markStopped).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: "conn1",
        reason: "app_removed",
        eventKind: "deauthorized",
      }),
    );
  });

  it("matches a Page that removed Village by its profile_id", async () => {
    h.findConnections.mockResolvedValue([]);
    await deauthorize(
      post("https://x", signed({ algorithm: "HMAC-SHA256", user_id: 0, profile_id: "p9" })),
    );
    expect(h.findConnections).toHaveBeenCalledWith(
      expect.objectContaining({ where: { OR: [{ pageId: "p9" }], status: "active" } }),
    );
  });

  it("rejects a bad signature", async () => {
    const res = await deauthorize(post("https://x", "a.b"));
    expect(res.status).toBe(400);
  });
});

describe("newConfirmationCode", () => {
  it("is alphanumeric, as Meta requires", () => {
    for (let i = 0; i < 20; i += 1) expect(newConfirmationCode()).toMatch(/^[A-Z2-9]{12}$/);
  });
});
