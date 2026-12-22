import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  notify: vi.fn(),
  language: vi.fn(),
  receiptFind: vi.fn(),
  receiptUpdateMany: vi.fn(),
  prefsFind: vi.fn(),
  mapFind: vi.fn(),
  mapCreate: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    storefrontLeadReceipt: { findUnique: m.receiptFind, updateMany: m.receiptUpdateMany },
    providerPreferences: { findUnique: m.prefsFind },
    mapLink: { findUnique: m.mapFind, create: m.mapCreate },
  },
}));
vi.mock("@/lib/delivery/notify-provider", () => ({ notifyProvider: m.notify }));
vi.mock("@/lib/locale/preferred-language", () => ({ loadProviderPreferredLanguage: m.language }));

import {
  composeStorefrontLeadAlert,
  recordStorefrontLeadAlertGaveUp,
  sendStorefrontLeadAlert,
  storefrontLeadAlertIdempotencyKey,
  type StorefrontLeadAlertInput,
} from "@/lib/inbox/storefront-lead-alert";

const LEAD_ID = "44444444-4444-4444-8444-444444444444";
const INPUT: StorefrontLeadAlertInput = {
  tenantId: "t1",
  leadId: LEAD_ID,
  conversationId: "c1",
  customerActorId: "a1",
  customerName: "Dana Lee",
  customerPhoneE164: "+14045550123",
  customerEmail: null,
  service: "House wash",
  note: "Two stories",
  requestedQuote: true,
  mediaImageUrls: [],
  preview: "House wash\nTwo stories",
  freeReply: null,
  idempotencyKey: `storefront-lead-alert:${LEAD_ID}`,
};

beforeEach(() => {
  vi.clearAllMocks();
  m.notify.mockResolvedValue({ ok: true });
  m.language.mockResolvedValue("en");
  m.receiptFind.mockResolvedValue({ ownerAlertSentAt: null });
  m.receiptUpdateMany.mockResolvedValue({ count: 1 });
  m.prefsFind.mockResolvedValue(null);
  m.mapFind.mockResolvedValue(null);
  m.mapCreate.mockResolvedValue({ code: "abcdEFGH23" });
});

describe("storefrontLeadAlertIdempotencyKey", () => {
  it("keys by lead, else by inbound message", () => {
    expect(storefrontLeadAlertIdempotencyKey({ leadId: "L", inboundMessageId: "M" })).toBe(
      "storefront-lead-alert:L",
    );
    expect(storefrontLeadAlertIdempotencyKey({ inboundMessageId: "M" })).toBe(
      "storefront-lead-alert:M",
    );
  });
});

describe("composeStorefrontLeadAlert", () => {
  it("renders the new lead card from an old payload and adds no line on unlimited plans", () => {
    expect(composeStorefrontLeadAlert(INPUT, "en")).toBe(
      'New lead: House wash. Dana L. (404) 555-0123.\nNote: "Two stories"',
    );
  });

  it("follows the owner's one-line preference", () => {
    expect(
      composeStorefrontLeadAlert(INPUT, "en", {
        prefs: { format: "one_line", source: true, contact: true, address: true, mapLink: true },
      }),
    ).toBe("New lead: House wash · Dana L. · (404) 555-0123");
  });

  it("ends with the Free plan line", () => {
    const counted = composeStorefrontLeadAlert(
      { ...INPUT, freeReply: { used: 2, cap: 5, overCap: false } },
      "en",
    );
    expect(counted.split("\n").at(-1)).toBe("That's 2 of your 5 free agent replies this month.");

    const last = composeStorefrontLeadAlert(
      { ...INPUT, freeReply: { used: 5, cap: 5, overCap: false } },
      "en",
    );
    expect(last.split("\n").at(-1)).toBe(
      "That was your last free agent reply this month. Lite answers every lead.",
    );

    const over = composeStorefrontLeadAlert(
      { ...INPUT, freeReply: { used: 5, cap: 5, overCap: true } },
      "en",
    );
    expect(over.split("\n").at(-1)).toBe(
      "You've used your 5 free agent replies this month, so I didn't text Dana back. Lite answers every lead.",
    );
  });

  it("localizes the footer with the alert", () => {
    const text = composeStorefrontLeadAlert(
      { ...INPUT, freeReply: { used: 5, cap: 5, overCap: true } },
      "es",
    );
    expect(text).toContain("Nueva solicitud: House wash.");
    expect(text.split("\n").at(-1)).toContain("no le escribí a Dana");
  });
});

describe("sendStorefrontLeadAlert", () => {
  it("texts the owner and marks the lead's receipt", async () => {
    const result = await sendStorefrontLeadAlert(INPUT);

    expect(result).toEqual({ ok: true, duplicate: false });
    expect(m.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "t1",
        sourceConversationId: "c1",
        message: expect.stringContaining("New lead: House wash. Dana L. (404) 555-0123."),
        pendingFacts: expect.objectContaining({ customerActorId: "a1" }),
      }),
    );
    expect(m.receiptUpdateMany).toHaveBeenCalledWith({
      where: { tenantId: "t1", leadId: LEAD_ID },
      data: { ownerAlertSentAt: expect.any(Date), ownerAlertFailedReason: null },
    });
  });

  it("sends the full card with structured details and a short map link", async () => {
    await sendStorefrontLeadAlert({
      ...INPUT,
      leadDetails: {
        service: "house wash, 2 stories",
        address: { line1: "742 Ponce de Leon Ave NE", city: "Atlanta", state: "GA", zip: "30306" },
        source: { kind: "ad", label: "Instagram ad", campaign: "spring-house-wash" },
      },
      instantQuote: { estimate: "$450 to $585" },
      customerReplyQueued: true,
      consentSms: true,
      freeReply: { used: 2, cap: 5, overCap: false },
    });

    expect(m.notify.mock.calls[0]![0].message).toBe(
      "New lead: house wash, 2 stories. Dana L. (404) 555-0123. 742 Ponce de Leon Ave NE, Atlanta. " +
        "From Instagram ad (spring-house-wash). I'm texting Dana a $450 to $585 estimate and your next open times.\n" +
        "Map: http://localhost:3000/m/abcdEFGH23\n" +
        "That's 2 of your 5 free agent replies this month.",
    );
  });

  it("uses the stored one-line preference when sending", async () => {
    m.prefsFind.mockResolvedValue({ channelPolicy: { leadAlerts: { format: "one_line" } } });
    await sendStorefrontLeadAlert(INPUT);
    expect(m.notify.mock.calls[0]![0].message).toBe(
      "New lead: House wash · Dana L. · (404) 555-0123",
    );
    expect(m.mapCreate).not.toHaveBeenCalled();
  });

  it("does not text twice for a lead whose alert already went out", async () => {
    m.receiptFind.mockResolvedValue({ ownerAlertSentAt: new Date() });

    const result = await sendStorefrontLeadAlert(INPUT);

    expect(result).toEqual({ ok: true, duplicate: true });
    expect(m.notify).not.toHaveBeenCalled();
  });

  it("passes a delivery miss back so the caller can wait and retry", async () => {
    m.notify.mockResolvedValue({ ok: false, reason: "no_provider_actor" });

    const result = await sendStorefrontLeadAlert(INPUT);

    expect(result).toEqual({ ok: false, reason: "no_provider_actor" });
    expect(m.receiptUpdateMany).not.toHaveBeenCalled();
  });

  it("does not throw (and so re-text) when only the sent marker fails", async () => {
    m.receiptUpdateMany.mockRejectedValue(new Error("db blip"));

    await expect(sendStorefrontLeadAlert(INPUT)).resolves.toEqual({ ok: true, duplicate: false });
  });

  it("skips the receipt without a lead id", async () => {
    await sendStorefrontLeadAlert({ ...INPUT, leadId: null });

    expect(m.receiptFind).not.toHaveBeenCalled();
    expect(m.receiptUpdateMany).not.toHaveBeenCalled();
    expect(m.notify).toHaveBeenCalled();
  });
});

describe("recordStorefrontLeadAlertGaveUp", () => {
  it("marks an unsent receipt with the reason", async () => {
    await recordStorefrontLeadAlertGaveUp(INPUT, "no_provider_actor");

    expect(m.receiptUpdateMany).toHaveBeenCalledWith({
      where: { tenantId: "t1", leadId: LEAD_ID, ownerAlertSentAt: null },
      data: { ownerAlertGaveUpAt: expect.any(Date), ownerAlertFailedReason: "no_provider_actor" },
    });
  });
});
