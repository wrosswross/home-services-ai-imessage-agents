// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { updateMany, findUnique, recordEvent, createLink, revokeLinks } = vi.hoisted(() => ({
  updateMany: vi.fn(),
  findUnique: vi.fn(),
  recordEvent: vi.fn(),
  createLink: vi.fn(),
  revokeLinks: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({ prisma: { metaPageConnection: { updateMany, findUnique } } }));
vi.mock("@/records/lib/meta/connect/events", () => ({ recordMetaConnectionEvent: recordEvent }));
vi.mock("@/records/lib/meta/connect/links", () => ({
  createConnectLink: createLink,
  revokeOpenConnectLinks: revokeLinks,
}));
vi.mock("@/records/lib/meta/health/lead-ads-events", () => ({
  mirrorLeadAdsEvent: vi.fn(),
  metaDrawerUrl: () => "https://village.example.com/forms?metaConnect=open",
}));
vi.mock("@/records/lib/resend", () => ({
  getResendClient: vi.fn(),
  RESEND_FROM_DEFAULT: "Village <a@b.example.com>",
}));

import { markConnectionStopped } from "@/records/lib/meta/health/stop";

const now = new Date("2026-12-14T14:05:00Z");
const row = (over: Record<string, unknown> = {}) => ({
  id: "conn1",
  providerProfileId: "prov1",
  pageId: "p1",
  pageName: "Ridgeline Lawn & Wash",
  connectedByKind: "link",
  connectedByName: "Sam Ortiz",
  alertEmail: "sam@peachtree.example.com",
  providerProfile: {
    userId: "user1",
    businessName: "Ridgeline Lawn & Wash",
    timezone: "America/New_York",
    user: { email: "jordan@ridgeline.example.com" },
  },
  ...over,
});

describe("markConnectionStopped", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateMany.mockResolvedValue({ count: 1 });
    findUnique.mockResolvedValue(row());
    createLink.mockResolvedValue({
      id: "link1",
      token: "tok",
      url: "https://village.example.com/c/tok",
      expiresAt: new Date("2026-12-21T14:05:00Z"),
    });
  });

  it("stops once, emails the connector a new link, and tells the owner through comms", async () => {
    const sendEmail = vi.fn(async () => undefined);
    const mirror = vi.fn(async () => true);
    const done = await markConnectionStopped(
      {
        connectionId: "conn1",
        reason: "signed_out",
        detail: "token invalid",
        actorName: "Village",
      },
      { sendEmail, mirror, now },
    );
    expect(done).toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "conn1", status: "active" },
      data: expect.objectContaining({
        status: "needs_reconnect",
        statusReason: "signed_out",
        stoppedAt: now,
        adsTokenCiphertext: null,
      }),
    });
    expect(createLink).toHaveBeenCalledWith(
      expect.objectContaining({
        purpose: "reconnect",
        sentToEmail: "sam@peachtree.example.com",
        createdByUserId: "user1",
      }),
    );
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: "sam@peachtree.example.com", replyTo: "jordan@ridgeline.example.com" }),
    );
    expect(mirror).toHaveBeenCalledWith("prov1", {
      kind: "stopped",
      idempotencyKey: `meta-stopped:conn1:${now.toISOString()}`,
      pageName: "Ridgeline Lawn & Wash",
      reason: "signed_out",
      connectorName: "Sam Ortiz",
      connectorEmailed: true,
      stoppedAt: now.toISOString(),
      drawerUrl: "https://village.example.com/forms?metaConnect=open",
    });
    expect(recordEvent).toHaveBeenCalledWith(expect.objectContaining({ kind: "broken" }));
  });

  it("tells no one twice: an already stopped connection is left alone", async () => {
    updateMany.mockResolvedValue({ count: 0 });
    const mirror = vi.fn();
    expect(
      await markConnectionStopped(
        { connectionId: "conn1", reason: "signed_out", detail: "x", actorName: "Village" },
        { mirror, now },
      ),
    ).toBe(false);
    expect(mirror).not.toHaveBeenCalled();
    expect(createLink).not.toHaveBeenCalled();
  });

  it("sends no link to a connector who lost the Page; the owner picks someone else", async () => {
    const sendEmail = vi.fn();
    const mirror = vi.fn(async () => true);
    await markConnectionStopped(
      { connectionId: "conn1", reason: "page_access_lost", detail: "x", actorName: "Village" },
      { sendEmail, mirror, now },
    );
    expect(sendEmail).not.toHaveBeenCalled();
    expect(mirror).toHaveBeenCalledWith(
      "prov1",
      expect.objectContaining({ connectorEmailed: false }),
    );
  });

  it("emails no one when the owner connected it; the owner's text has the drawer link", async () => {
    findUnique.mockResolvedValue(
      row({ connectedByKind: "owner", connectedByName: null, alertEmail: null }),
    );
    const sendEmail = vi.fn();
    const mirror = vi.fn(async () => true);
    await markConnectionStopped(
      { connectionId: "conn1", reason: "signed_out", detail: "x", actorName: "Village" },
      { sendEmail, mirror, now },
    );
    expect(sendEmail).not.toHaveBeenCalled();
    expect(mirror).toHaveBeenCalledWith("prov1", expect.objectContaining({ connectorName: null }));
  });

  it("takes back the link when the email fails, and still tells the owner", async () => {
    const sendEmail = vi.fn(async () => {
      throw new Error("resend down");
    });
    const mirror = vi.fn(async () => true);
    await markConnectionStopped(
      { connectionId: "conn1", reason: "signed_out", detail: "x", actorName: "Village" },
      { sendEmail, mirror, now },
    );
    expect(revokeLinks).toHaveBeenCalledWith("prov1", now);
    expect(mirror).toHaveBeenCalledWith(
      "prov1",
      expect.objectContaining({ connectorEmailed: false }),
    );
  });
});
