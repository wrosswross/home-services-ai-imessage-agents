// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  findConnection: vi.fn(),
  updateConnection: vi.fn(),
  findRoutes: vi.fn(),
  findReceipts: vi.fn(),
  findProfile: vi.fn(),
  recordEvent: vi.fn(),
  createLink: vi.fn(),
  revokeLinks: vi.fn(),
  findOpenLink: vi.fn(),
  markStopped: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    metaPageConnection: { findUnique: h.findConnection, update: h.updateConnection },
    metaFormRoute: { findMany: h.findRoutes },
    metaLeadReceipt: { findMany: h.findReceipts },
    providerProfile: { findUnique: h.findProfile },
  },
}));
vi.mock("@/records/lib/meta/connect/events", () => ({ recordMetaConnectionEvent: h.recordEvent }));
vi.mock("@/records/lib/meta/connect/links", () => ({
  createConnectLink: h.createLink,
  revokeOpenConnectLinks: h.revokeLinks,
  findOpenConnectLink: h.findOpenLink,
}));
vi.mock("@/records/lib/meta/health/stop", () => ({ markConnectionStopped: h.markStopped }));
vi.mock("@/records/lib/meta/health/lead-ads-events", () => ({
  mirrorLeadAdsEvent: vi.fn(),
  metaDrawerUrl: () => "https://village.example.com/forms?metaConnect=open",
}));
vi.mock("@/records/lib/meta/process-lead-ad", () => ({ processMetaLead: vi.fn() }));
vi.mock("@/records/lib/meta/token-crypto", () => ({ decryptMetaToken: () => "page-token" }));
vi.mock("@/records/lib/resend", () => ({
  getResendClient: vi.fn(),
  RESEND_FROM_DEFAULT: "Village <a@b.example.com>",
}));

import { MetaGraphError } from "@/records/lib/meta/connect/graph";
import {
  expiryWarningDue,
  pullSince,
  resendStopAlert,
  runConnectionCheck,
} from "@/records/lib/meta/health/check-connection";

const now = new Date("2026-12-16T14:41:00Z");
const DAY = 24 * 60 * 60 * 1000;
const app = { appId: "111", appSecret: "s", configId: "c" };

const connection = (over: Record<string, unknown> = {}) => ({
  id: "conn1",
  providerProfileId: "prov1",
  pageId: "p1",
  pageName: "Ridgeline Lawn & Wash",
  status: "active",
  tokenCiphertext: "enc",
  textingMode: "all",
  connectedByKind: "link",
  connectedByName: "Sam Ortiz",
  alertEmail: "sam@peachtree.example.com",
  lastCheckedAt: new Date(now.getTime() - DAY),
  createdAt: new Date("2026-11-01T00:00:00Z"),
  dataAccessExpiresAt: new Date(now.getTime() + 60 * DAY),
  expiryWarnedAt: null,
  ...over,
});

const okToken = (over: Record<string, unknown> = {}) => ({
  isValid: true,
  expiresAt: null,
  dataAccessExpiresAt: new Date(now.getTime() + 60 * DAY),
  scopes: [],
  granularScopes: [],
  userId: "u1",
  errorCode: null,
  errorSubcode: null,
  ...over,
});

const baseDeps = (over: Record<string, unknown> = {}) => ({
  app,
  debugToken: vi.fn(async () => okToken()),
  readPage: vi.fn(async () => ({ id: "p1", name: null })),
  isSubscribed: vi.fn(async () => true),
  subscribe: vi.fn(async () => true),
  fetchForms: vi.fn(async () => [
    { id: "f1", name: "Fall", status: "ACTIVE", questions: [] },
    { id: "f_off", name: "Old", status: "ACTIVE", questions: [] },
  ]),
  listLeads: vi.fn(async (formId: string) =>
    formId === "f1"
      ? [
          { id: "lg_known", createdTime: new Date("2026-12-15T10:00:00Z") },
          { id: "lg_missed", createdTime: new Date("2026-12-15T12:00:00Z") },
        ]
      : [],
  ),
  process: vi.fn(async () => ({ status: "delivered", leadId: "lead_x" })),
  sendEmail: vi.fn(async () => undefined),
  mirror: vi.fn(async () => true),
  ...over,
});

describe("pullSince and expiryWarningDue", () => {
  it("starts at the last good check (or the gap) minus overlap, never past 90 days", () => {
    const last = new Date("2026-12-15T14:41:00Z");
    expect(
      pullSince({ gapSince: null, lastCheckedAt: last, createdAt: last, now }).toISOString(),
    ).toBe("2026-12-15T12:41:00.000Z");
    const gap = new Date("2026-12-13T09:00:00Z");
    expect(
      pullSince({ gapSince: gap, lastCheckedAt: last, createdAt: last, now }).toISOString(),
    ).toBe("2026-12-13T07:00:00.000Z");
    const old = new Date("2026-01-01T00:00:00Z");
    expect(pullSince({ gapSince: null, lastCheckedAt: old, createdAt: old, now }).getTime()).toBe(
      now.getTime() - 90 * DAY,
    );
  });

  it("is due inside seven days, once", () => {
    const in5 = new Date(now.getTime() + 5 * DAY);
    expect(expiryWarningDue({ dataAccessExpiresAt: in5, expiryWarnedAt: null, now })).toBe(true);
    expect(expiryWarningDue({ dataAccessExpiresAt: in5, expiryWarnedAt: now, now })).toBe(false);
    expect(
      expiryWarningDue({
        dataAccessExpiresAt: new Date(now.getTime() + 9 * DAY),
        expiryWarnedAt: null,
        now,
      }),
    ).toBe(false);
    expect(expiryWarningDue({ dataAccessExpiresAt: null, expiryWarnedAt: null, now })).toBe(false);
  });
});

describe("runConnectionCheck", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.findConnection.mockResolvedValue(connection());
    h.findRoutes.mockResolvedValue([
      { formId: "f1", enabled: true },
      { formId: "f_off", enabled: false },
    ]);
    h.findReceipts.mockResolvedValue([{ leadgenId: "lg_known" }]);
    h.updateConnection.mockResolvedValue({});
    h.findProfile.mockResolvedValue({
      userId: "user1",
      businessName: "Ridgeline Lawn & Wash",
      timezone: "America/New_York",
      user: { email: "jordan@ridgeline.example.com", firstName: "Jordan" },
    });
    h.createLink.mockResolvedValue({
      id: "link1",
      token: "t",
      url: "https://village.example.com/c/t",
      expiresAt: new Date(now.getTime() + 7 * DAY),
    });
  });

  it("delivers only the missed lead, as a sweep, from forms still on, and logs it for the owner", async () => {
    const deps = baseDeps();
    const out = await runConnectionCheck("conn1", { trigger: "daily", now }, deps as never);
    expect(out).toEqual({
      status: "ok",
      pulled: 2,
      recovered: 1,
      resubscribed: false,
      warned: false,
    });
    expect(deps.listLeads).toHaveBeenCalledTimes(1);
    expect(deps.listLeads).toHaveBeenCalledWith(
      "f1",
      "page-token",
      new Date(now.getTime() - DAY - 2 * 60 * 60 * 1000),
    );
    expect(deps.process).toHaveBeenCalledTimes(1);
    expect(deps.process).toHaveBeenCalledWith(
      { leadgenId: "lg_missed", pageId: "p1", formId: "f1", adId: null },
      expect.objectContaining({
        connectionId: "conn1",
        providerProfileId: "prov1",
        textingMode: "all",
      }),
      { receivedVia: "sweep" },
    );
    expect(h.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "leads_recovered",
        detail: expect.objectContaining({ count: 1 }),
      }),
    );
    expect(h.updateConnection).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ lastCheckedAt: now }) }),
    );
  });

  it("never counts a lead the lead path already had (a duplicate key)", async () => {
    const deps = baseDeps({ process: vi.fn(async () => ({ status: "duplicate" })) });
    const out = await runConnectionCheck("conn1", { trigger: "daily", now }, deps as never);
    expect(out).toMatchObject({ recovered: 0 });
    expect(h.recordEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: "leads_recovered" }),
    );
  });

  it("after a reconnect, pulls from the gap", async () => {
    const deps = baseDeps();
    const gapSince = new Date("2026-12-13T09:00:00Z");
    await runConnectionCheck("conn1", { trigger: "reconnected", gapSince, now }, deps as never);
    expect(deps.listLeads).toHaveBeenCalledWith(
      "f1",
      "page-token",
      new Date(gapSince.getTime() - 2 * 60 * 60 * 1000),
    );
  });

  it("stops the connection when the token is dead, and pulls nothing", async () => {
    const deps = baseDeps({
      debugToken: vi.fn(async () => okToken({ isValid: false, errorCode: 190 })),
    });
    const out = await runConnectionCheck("conn1", { trigger: "daily", now }, deps as never);
    expect(out).toEqual({ status: "stopped", reason: "signed_out" });
    expect(h.markStopped).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: "conn1", reason: "signed_out" }),
      expect.anything(),
    );
    expect(deps.listLeads).not.toHaveBeenCalled();
  });

  it("reads a refused lead read on a good token as Leads access blocked, the second time in a row", async () => {
    const refuse = () =>
      baseDeps({
        listLeads: vi.fn(async () => {
          throw new MetaGraphError({ status: 400, code: 100, subcode: null, message: "" });
        }),
      });
    // First sight: no stop, no owner text, the window holds.
    const first = await runConnectionCheck("conn1", { trigger: "daily", now }, refuse() as never);
    expect(first.status).toBe("ok");
    expect(h.markStopped).not.toHaveBeenCalled();
    const saved = h.updateConnection.mock.calls.at(-1)![0].data;
    expect(saved.lastError).toMatch(/^suspect: leads read refused on form f1/);
    expect(saved.lastCheckedAt).toBeUndefined();

    // The next check sees it again: now it stops.
    h.findConnection.mockResolvedValue(connection({ lastError: saved.lastError }));
    const second = await runConnectionCheck("conn1", { trigger: "daily", now }, refuse() as never);
    expect(second).toEqual({ status: "stopped", reason: "leads_access_blocked" });
    expect(h.markStopped).toHaveBeenCalledTimes(1);
  });

  it("stops at once on a definitive refusal of the lead read (permission error)", async () => {
    const deps = baseDeps({
      listLeads: vi.fn(async () => {
        throw new MetaGraphError({ status: 403, code: 200, subcode: null, message: "" });
      }),
    });
    const out = await runConnectionCheck("conn1", { trigger: "daily", now }, deps as never);
    expect(out).toEqual({ status: "stopped", reason: "leads_access_blocked" });
  });

  it("keeps the window when a form's lead list didn't answer or there were too many to deliver", async () => {
    const flaky = baseDeps({
      listLeads: vi.fn(async () => {
        throw new MetaGraphError({ status: 500, code: 2, subcode: null, message: "" });
      }),
    });
    await runConnectionCheck("conn1", { trigger: "daily", now }, flaky as never);
    expect(h.updateConnection.mock.calls.at(-1)![0].data.lastCheckedAt).toBeUndefined();
    expect(h.markStopped).not.toHaveBeenCalled();

    const many = Array.from({ length: 60 }, (_, i) => ({
      id: `lg_${i}`,
      createdTime: new Date("2026-12-15T12:00:00Z"),
    }));
    const busy = baseDeps({ listLeads: vi.fn(async (f: string) => (f === "f1" ? many : [])) });
    await runConnectionCheck("conn1", { trigger: "daily", now }, busy as never);
    expect(busy.process).toHaveBeenCalledTimes(50);
    expect(h.updateConnection.mock.calls.at(-1)![0].data.lastCheckedAt).toBeUndefined();
  });

  it("tells no one when Meta doesn't answer", async () => {
    const deps = baseDeps({
      readPage: vi.fn(async () => {
        throw new MetaGraphError({ status: 503, code: null, subcode: null, message: "" });
      }),
    });
    const out = await runConnectionCheck("conn1", { trigger: "daily", now }, deps as never);
    expect(out.status).toBe("unknown");
    expect(h.markStopped).not.toHaveBeenCalled();
  });

  it("emails the connector a new link seven days before data access runs out, once", async () => {
    const ends = new Date(now.getTime() + 6 * DAY);
    const deps = baseDeps({
      debugToken: vi.fn(async () => okToken({ dataAccessExpiresAt: ends })),
    });
    const out = await runConnectionCheck("conn1", { trigger: "daily", now }, deps as never);
    expect(out).toMatchObject({ warned: true });
    expect(deps.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "sam@peachtree.example.com",
        email: expect.objectContaining({ subject: expect.stringMatching(/^Reconnect /) }),
      }),
    );
    expect(h.recordEvent).toHaveBeenCalledWith(expect.objectContaining({ kind: "expiry_warned" }));
    expect(h.updateConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ expiryWarnedAt: now, dataAccessExpiresAt: ends }),
      }),
    );

    vi.clearAllMocks();
    h.findConnection.mockResolvedValue(
      connection({ dataAccessExpiresAt: ends, expiryWarnedAt: now }),
    );
    h.findRoutes.mockResolvedValue([]);
    h.findReceipts.mockResolvedValue([]);
    const again = baseDeps({
      debugToken: vi.fn(async () => okToken({ dataAccessExpiresAt: ends })),
    });
    expect(
      await runConnectionCheck("conn1", { trigger: "daily", now }, again as never),
    ).toMatchObject({ warned: false });
    expect(again.sendEmail).not.toHaveBeenCalled();
  });

  it("warns the connector seven days before the ads token runs out, worded for spend, once", async () => {
    const tokenEnds = new Date(now.getTime() + 5 * DAY);
    h.findConnection.mockResolvedValue(
      connection({
        adsTokenCiphertext: "enc-ads",
        adsTokenExpiresAt: tokenEnds,
        adsTokenWarnedAt: null,
      }),
    );
    const deps = baseDeps();
    const out = await runConnectionCheck("conn1", { trigger: "daily", now }, deps as never);
    // Data access is 60 days out: only the spend warning goes.
    expect(out).toMatchObject({ warned: false });
    expect(deps.sendEmail).toHaveBeenCalledTimes(1);
    const sent = (deps.sendEmail.mock.calls[0] as unknown[])[0] as {
      to: string;
      email: { subject: string; text: string };
    };
    expect(sent.to).toBe("sam@peachtree.example.com");
    expect(sent.email.subject).toMatch(/^Reconnect /);
    expect(sent.email.text).toContain("ad spend");
    expect(sent.email.text).toContain("Leads keep coming in.");
    expect(sent.email.text).not.toContain("\u2014");
    expect(h.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "expiry_warned",
        detail: expect.objectContaining({ for: "ad_spend" }),
      }),
    );
    expect(h.updateConnection.mock.calls.at(-1)![0].data).toMatchObject({
      adsTokenWarnedAt: now,
      expiryWarnedAt: null,
    });

    vi.clearAllMocks();
    h.findConnection.mockResolvedValue(
      connection({
        adsTokenCiphertext: "enc-ads",
        adsTokenExpiresAt: tokenEnds,
        adsTokenWarnedAt: now,
      }),
    );
    h.findRoutes.mockResolvedValue([]);
    h.findReceipts.mockResolvedValue([]);
    const again = baseDeps();
    await runConnectionCheck("conn1", { trigger: "daily", now }, again as never);
    expect(again.sendEmail).not.toHaveBeenCalled();
  });

  it("sends one link when data access and the ads token both run out this week", async () => {
    const ends = new Date(now.getTime() + 4 * DAY);
    h.findConnection.mockResolvedValue(
      connection({
        adsTokenCiphertext: "enc-ads",
        adsTokenExpiresAt: new Date(now.getTime() + 6 * DAY),
        adsTokenWarnedAt: null,
      }),
    );
    const deps = baseDeps({
      debugToken: vi.fn(async () => okToken({ dataAccessExpiresAt: ends })),
    });
    const out = await runConnectionCheck("conn1", { trigger: "daily", now }, deps as never);
    expect(out).toMatchObject({ warned: true });
    expect(deps.sendEmail).toHaveBeenCalledTimes(1);
    expect(h.updateConnection.mock.calls.at(-1)![0].data).toMatchObject({
      expiryWarnedAt: now,
      adsTokenWarnedAt: now,
    });
  });

  it("no spend warning without a stored ads token", async () => {
    h.findConnection.mockResolvedValue(
      connection({
        adsTokenCiphertext: null,
        adsTokenExpiresAt: new Date(now.getTime() + 2 * DAY),
      }),
    );
    const deps = baseDeps();
    await runConnectionCheck("conn1", { trigger: "daily", now }, deps as never);
    expect(deps.sendEmail).not.toHaveBeenCalled();
  });

  it("emails the owner when the owner connected it", async () => {
    h.findConnection.mockResolvedValue(
      connection({ connectedByKind: "owner", connectedByName: null, alertEmail: null }),
    );
    const ends = new Date(now.getTime() + 3 * DAY);
    const deps = baseDeps({
      debugToken: vi.fn(async () => okToken({ dataAccessExpiresAt: ends })),
    });
    await runConnectionCheck("conn1", { trigger: "daily", now }, deps as never);
    expect(deps.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: "jordan@ridgeline.example.com" }),
    );
  });

  it("logs a silent re-subscribe", async () => {
    const deps = baseDeps({ isSubscribed: vi.fn(async () => false) });
    const out = await runConnectionCheck("conn1", { trigger: "daily", now }, deps as never);
    expect(out).toMatchObject({ resubscribed: true });
    expect(h.recordEvent).toHaveBeenCalledWith(expect.objectContaining({ kind: "resubscribed" }));
  });

  it("skips a stopped connection: its token is dead until someone reconnects", async () => {
    h.findConnection.mockResolvedValue(connection({ status: "needs_reconnect" }));
    const deps = baseDeps();
    expect(await runConnectionCheck("conn1", { trigger: "daily", now }, deps as never)).toEqual({
      status: "skipped",
      reason: "not_active",
    });
  });
});

describe("resendStopAlert", () => {
  it("sends the same stop again under the same key (comms never doubles it)", async () => {
    const stoppedAt = new Date("2026-12-14T14:05:00Z");
    h.findConnection.mockResolvedValue({
      ...connection({ status: "needs_reconnect" }),
      statusReason: "signed_out",
      stoppedAt,
    });
    h.findOpenLink.mockResolvedValue({ sentToEmail: "sam@peachtree.example.com" });
    const mirror = vi.fn(async () => true);
    await resendStopAlert("conn1", { mirror });
    expect(mirror).toHaveBeenCalledWith(
      "prov1",
      expect.objectContaining({
        idempotencyKey: `meta-stopped:conn1:${stoppedAt.toISOString()}`,
        connectorEmailed: true,
      }),
    );
  });
});
