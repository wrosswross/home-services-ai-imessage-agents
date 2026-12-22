// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { connFind, routeFind, receiptFind, eventsFind, recordEvent } = vi.hoisted(() => ({
  connFind: vi.fn(),
  routeFind: vi.fn(),
  receiptFind: vi.fn(),
  eventsFind: vi.fn(),
  recordEvent: vi.fn(),
}));
vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    metaPageConnection: { findUnique: connFind },
    metaFormRoute: { findUnique: routeFind },
    metaLeadReceipt: { findUnique: receiptFind },
    metaConnectionEvent: { findMany: eventsFind },
  },
}));
vi.mock("@/records/lib/meta/connect/events", () => ({ recordMetaConnectionEvent: recordEvent }));
const { fetchFirstReplyPreview } = vi.hoisted(() => ({ fetchFirstReplyPreview: vi.fn() }));
vi.mock("@/records/lib/meta/connect/reply-preview", () => ({ fetchFirstReplyPreview }));

import { readTestLeadStatus, sendConnectionTestLead } from "@/records/lib/meta/connect/test-lead";
import { encryptMetaToken } from "@/records/lib/meta/token-crypto";

describe("test lead step", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.META_TOKEN_KEY = Buffer.alloc(32, 5).toString("base64");
    connFind.mockResolvedValue({
      id: "conn1",
      providerProfileId: "prof1",
      status: "active",
      tokenCiphertext: encryptMetaToken("page-token"),
    });
    routeFind.mockResolvedValue({ formName: "Fall cleanup form" });
  });
  afterEach(() => {
    delete process.env.META_TOKEN_KEY;
  });

  it("sends one test lead with the decrypted Page token and logs it", async () => {
    const createTestLead = vi.fn(async () => ({ ok: true as const, leadId: "tl1" }));
    const out = await sendConnectionTestLead(
      { connectionId: "conn1", formId: "f1", actorName: "Sam" },
      { createTestLead },
    );
    expect(out).toMatchObject({ ok: true, leadgenId: "tl1" });
    expect(createTestLead).toHaveBeenCalledWith("f1", "page-token");
    expect(recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "test_lead",
        detail: expect.objectContaining({ phase: "sent", leadgenId: "tl1" }),
      }),
    );
  });

  it("refuses a form that isn't on the connection, and a stopped connection", async () => {
    routeFind.mockResolvedValueOnce(null);
    await expect(
      sendConnectionTestLead(
        { connectionId: "conn1", formId: "other", actorName: null },
        { createTestLead: vi.fn() },
      ),
    ).resolves.toEqual({ ok: false, reason: "unknown_form" });
    connFind.mockResolvedValueOnce({
      id: "conn1",
      providerProfileId: "prof1",
      status: "needs_reconnect",
      tokenCiphertext: "",
    });
    await expect(
      sendConnectionTestLead(
        { connectionId: "conn1", formId: "f1", actorName: null },
        { createTestLead: vi.fn() },
      ),
    ).resolves.toEqual({ ok: false, reason: "not_connected" });
  });

  it("reports the seconds from send to arrival and what Village read", async () => {
    receiptFind.mockResolvedValue({
      connectionId: "conn1",
      isTest: true,
      formId: "f1",
      receivedAt: new Date("2026-12-02T15:00:06Z"),
    });
    eventsFind.mockResolvedValue([
      {
        detail: {
          phase: "received",
          leadgenId: "tl1",
          service: "Fall leaf cleanup",
          address: null,
        },
      },
      { detail: { phase: "sent", leadgenId: "tl1", sentAt: "2026-12-02T15:00:00Z" } },
    ]);
    await expect(readTestLeadStatus({ connectionId: "conn1", leadgenId: "tl1" })).resolves.toEqual({
      received: true,
      seconds: 6,
      formName: "Fall cleanup form",
      service: "Fall leaf cleanup",
      address: null,
      reply: null,
    });
    expect(fetchFirstReplyPreview).not.toHaveBeenCalled();
  });

  it("previews Vinny's reply from the customer-safe services only, never the form name", async () => {
    receiptFind.mockResolvedValue({
      connectionId: "conn1",
      isTest: true,
      formId: "f1",
      receivedAt: new Date("2026-12-02T15:00:06Z"),
    });
    eventsFind.mockResolvedValue([
      {
        detail: {
          phase: "received",
          leadgenId: "tl1",
          service: "Fall cleanup form",
          customerServices: ["fall leaf cleanup"],
          addressLine1: "48 Wickford Ct",
        },
      },
    ]);
    fetchFirstReplyPreview.mockResolvedValue([
      "Hi there, it's Ridgeline Lawn & Wash. Thanks for asking about fall leaf cleanup at 48 Wickford Ct.",
    ]);
    const out = await readTestLeadStatus({
      connectionId: "conn1",
      leadgenId: "tl1",
      providerProfileId: "prof1",
    });
    expect(fetchFirstReplyPreview).toHaveBeenCalledWith({
      providerProfileId: "prof1",
      services: ["fall leaf cleanup"],
      addressLine1: "48 Wickford Ct",
    });
    expect(out).toMatchObject({ received: true, reply: [expect.stringContaining("fall leaf")] });
  });

  it("is not received until the receipt is this connection's test lead", async () => {
    receiptFind.mockResolvedValue({
      connectionId: "connX",
      isTest: true,
      formId: "f1",
      receivedAt: new Date(),
    });
    await expect(readTestLeadStatus({ connectionId: "conn1", leadgenId: "tl1" })).resolves.toEqual({
      received: false,
    });
  });
});
