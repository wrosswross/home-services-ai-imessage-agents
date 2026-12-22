// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  routeUpdateMany: vi.fn(),
  connFindUnique: vi.fn(),
  connUpdateMany: vi.fn(),
  mirror: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    metaFormRoute: { updateMany: h.routeUpdateMany },
    metaPageConnection: { findUnique: h.connFindUnique, updateMany: h.connUpdateMany },
  },
}));
vi.mock("@/records/lib/meta/health/lead-ads-events", () => ({
  mirrorLeadAdsEvent: h.mirror,
  metaDrawerUrl: () => "https://village.example.com/forms?metaConnect=open",
}));

import { raiseBoxUnknownOnce } from "@/records/lib/meta/health/box-unknown";
import { leadFailureMeansBroken, noteConnectionWebhook } from "@/records/lib/meta/health/webhook-signal";

const args = {
  providerProfileId: "prov1",
  connectionId: "conn1",
  formId: "f1",
  formName: "Fall cleanup",
};

describe("raiseBoxUnknownOnce", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.connFindUnique.mockResolvedValue({ pageName: "Ridgeline" });
  });

  it("raises one item per form: claims the form first, then tells comms", async () => {
    h.routeUpdateMany.mockResolvedValueOnce({ count: 1 });
    h.mirror.mockResolvedValue(true);
    expect(await raiseBoxUnknownOnce(args)).toBe(true);
    expect(h.routeUpdateMany).toHaveBeenCalledWith({
      where: { connectionId: "conn1", formId: "f1", boxUnknownRaisedAt: null },
      data: { boxUnknownRaisedAt: expect.any(Date) },
    });
    expect(h.mirror).toHaveBeenCalledWith("prov1", {
      kind: "form_box_unknown",
      idempotencyKey: "meta-box-unknown:conn1:f1",
      pageName: "Ridgeline",
      formName: "Fall cleanup",
      drawerUrl: "https://village.example.com/forms?metaConnect=open",
    });
  });

  it("does nothing for the form's next lead", async () => {
    h.routeUpdateMany.mockResolvedValueOnce({ count: 0 });
    expect(await raiseBoxUnknownOnce(args)).toBe(false);
    expect(h.mirror).not.toHaveBeenCalled();
  });

  it("gives the claim back when comms didn't take it, so the next lead tries again", async () => {
    h.routeUpdateMany.mockResolvedValue({ count: 1 });
    h.mirror.mockResolvedValue(false);
    expect(await raiseBoxUnknownOnce(args)).toBe(false);
    expect(h.routeUpdateMany).toHaveBeenLastCalledWith({
      where: { connectionId: "conn1", formId: "f1" },
      data: { boxUnknownRaisedAt: null },
    });
  });
});

describe("noteConnectionWebhook", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads Meta's access codes as broken, other failures as not", () => {
    expect(leadFailureMeansBroken({ status: "failed", reason: "graph 400 code 190" })).toBe(true);
    expect(leadFailureMeansBroken({ status: "failed", reason: "graph 403 code 200" })).toBe(true);
    expect(leadFailureMeansBroken({ status: "failed", reason: "graph 400 code 100" })).toBe(false);
    expect(leadFailureMeansBroken({ status: "retry_later", reason: "graph 500" })).toBe(false);
  });

  it("notes the webhook and lead times, and runs the check now on an access failure", async () => {
    const now = new Date("2026-12-14T14:05:00Z");
    const send = vi.fn(async () => undefined);
    await noteConnectionWebhook("conn1", { status: "delivered", leadId: "l1" }, { send, now });
    expect(h.connUpdateMany).toHaveBeenCalledWith({
      where: { id: "conn1" },
      data: { lastWebhookAt: now, lastLeadAt: now },
    });
    expect(send).not.toHaveBeenCalled();
    await noteConnectionWebhook(
      "conn1",
      { status: "failed", reason: "graph 400 code 190" },
      { send, now },
    );
    expect(send).toHaveBeenCalledWith("conn1");
  });
});
