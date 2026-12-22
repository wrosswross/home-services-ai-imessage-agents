import { beforeEach, describe, expect, it, vi } from "vitest";

import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";

const m = vi.hoisted(() => ({
  prefs: vi.fn(),
  existing: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  order: [] as string[],
  village: vi.fn(),
  deliver: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    providerPreferences: { findUnique: m.prefs },
    customerPlanOffer: { findUnique: m.existing, create: m.create, update: m.update, delete: m.remove },
  },
}));
vi.mock("@/lib/plan-offers/village-plan-offers", () => ({ requestPlanOfferAfterJob: m.village }));
vi.mock("@/lib/delivery/deliver-customer-sms", () => ({ deliverCustomerSms: m.deliver }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { sendPlanOfferAfterJob } from "@/lib/plan-offers/send-plan-offer";

const BUSINESS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BOOKING = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const ON = { channelPolicy: { customerCommunication: { planOffers: true } } };

const OFFER = {
  available: true,
  url: "https://village.example.com/p/k3x9",
  offer: { frequency: "every_2_weeks", pricePerVisitCents: 8500, seasonStartMonth: 3, seasonEndMonth: 11 },
  serviceName: "Lawn mowing",
  streetWeekday: 2,
  nextSeason: true,
  cardAvailable: true,
  businessName: "Ridgeline Lawn & Wash",
  customerId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  customerFirstName: "Sam",
  customerPhone: "(404) 555-0199",
};

beforeEach(() => {
  vi.clearAllMocks();
  m.prefs.mockResolvedValue(ON);
  m.existing.mockResolvedValue(null);
  m.village.mockResolvedValue({ ok: true, offer: OFFER });
  m.order = [];
  m.deliver.mockImplementation(async () => {
    m.order.push("send");
    return { ok: true, channel: "sms", messageId: "msg-1" };
  });
  m.create.mockImplementation(async () => {
    m.order.push("row");
    return { id: "row-1" };
  });
  m.update.mockResolvedValue({});
  m.remove.mockResolvedValue({});
});

describe("sendPlanOfferAfterJob", () => {
  it("asks one question through the send gate, as the business, and remembers the link", async () => {
    const out = await sendPlanOfferAfterJob({ providerProfileId: BUSINESS, bookingId: BOOKING, now: new Date("2026-12-01T15:00:00Z") });
    expect(out).toEqual({ sent: true, messageId: "msg-1" });
    expect(m.village).toHaveBeenCalledWith({ providerProfileId: BUSINESS, bookingId: BOOKING });
    expect(m.deliver).toHaveBeenCalledWith({
      tenantId: BUSINESS,
      phoneE164: "+14045550199",
      body: "Hi Sam, it's Ridgeline Lawn & Wash. Would you like us to take care of your lawn mowing every 2 weeks next season? It's $85 a visit, March to November, and you can skip anytime.",
      idempotencyKey: `plan-offer:${BOOKING}`,
      messageType: "planOffers",
      customerId: OFFER.customerId,
      bookingId: BOOKING,
    });
    expect(m.create.mock.calls[0]![0].data).toMatchObject({
      tenantId: BUSINESS,
      bookingId: BOOKING,
      customerPhone: "+14045550199",
      signUpUrl: OFFER.url,
      streetWeekday: 2,
      cardAvailable: true,
    });
    // The row exists before the text goes, so a fast yes finds it.
    expect(m.order).toEqual(["row", "send"]);
    expect(m.update).toHaveBeenCalledWith({ where: { id: "row-1" }, data: { messageId: "msg-1" } });
  });

  it("stays quiet until the owner turns plan offers on", async () => {
    m.prefs.mockResolvedValue({ channelPolicy: {} });
    expect(await sendPlanOfferAfterJob({ providerProfileId: BUSINESS, bookingId: BOOKING })).toEqual({
      sent: false,
      reason: "setting_off",
    });
    expect(m.village).not.toHaveBeenCalled();
    expect(m.deliver).not.toHaveBeenCalled();
  });

  it("never sends for the house tenant", async () => {
    expect(
      await sendPlanOfferAfterJob({ providerProfileId: VILLAGE_HOUSE_TENANT_ID, bookingId: BOOKING }),
    ).toEqual({ sent: false, reason: "house_tenant" });
    expect(m.prefs).not.toHaveBeenCalled();
  });

  it("strips dashes from the owner's names before they go in the text", async () => {
    m.village.mockResolvedValueOnce({
      ok: true,
      offer: { ...OFFER, businessName: "Ridgeline \u2014 Lawn & Wash", serviceName: "Mow \u2013 edge" },
    });
    await sendPlanOfferAfterJob({ providerProfileId: BUSINESS, bookingId: BOOKING });
    expect(m.deliver.mock.calls[0]![0].body).not.toMatch(/[\u2013\u2014]/);
  });

  it("takes the row back when the send throws, so a retry can send", async () => {
    m.deliver.mockRejectedValueOnce(new Error("gateway down"));
    await expect(sendPlanOfferAfterJob({ providerProfileId: BUSINESS, bookingId: BOOKING })).rejects.toThrow(
      "gateway down",
    );
    expect(m.remove).toHaveBeenCalledWith({ where: { id: "row-1" } });
    expect(m.update).not.toHaveBeenCalled();
  });

  it("keeps the row once the text went", async () => {
    await sendPlanOfferAfterJob({ providerProfileId: BUSINESS, bookingId: BOOKING });
    expect(m.remove).not.toHaveBeenCalled();
  });

  it("a second run for the same job sends nothing", async () => {
    m.create.mockRejectedValueOnce(Object.assign(new Error("dup"), { code: "P2002" }));
    expect(await sendPlanOfferAfterJob({ providerProfileId: BUSINESS, bookingId: BOOKING })).toEqual({
      sent: false,
      reason: "already_asked",
    });
    expect(m.deliver).not.toHaveBeenCalled();
  });

  it("asks once per job", async () => {
    m.existing.mockResolvedValue({ id: "o1" });
    expect((await sendPlanOfferAfterJob({ providerProfileId: BUSINESS, bookingId: BOOKING })).sent).toBe(false);
    expect(m.deliver).not.toHaveBeenCalled();
  });

  it("sends nothing when Village has no plan to offer or the gate refuses", async () => {
    m.village.mockResolvedValueOnce({ ok: true, offer: null, reason: "has_plan" });
    expect(await sendPlanOfferAfterJob({ providerProfileId: BUSINESS, bookingId: BOOKING })).toEqual({
      sent: false,
      reason: "has_plan",
    });
    expect(m.create).not.toHaveBeenCalled();
    m.deliver.mockResolvedValueOnce({ ok: false, reason: "suppressed" });
    expect(await sendPlanOfferAfterJob({ providerProfileId: BUSINESS, bookingId: BOOKING })).toEqual({
      sent: false,
      reason: "suppressed",
    });
    // Never asked, so no answer can match it.
    expect(m.remove).toHaveBeenCalledWith({ where: { id: "row-1" } });
  });
});
