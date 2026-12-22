import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  messageFindFirst: vi.fn(),
  eventFindFirst: vi.fn(),
  eventCreate: vi.fn(),
  queryRaw: vi.fn(),
}));
const send = vi.hoisted(() => vi.fn());
const emailAlert = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: { findFirst: db.messageFindFirst },
    conversationEvent: { findFirst: db.eventFindFirst, create: db.eventCreate },
    $queryRaw: db.queryRaw,
  },
}));
vi.mock("@/lib/channels/blooio/adapter", () => ({ blooioAdapter: { send } }));
vi.mock("@/lib/delivery/sms-sender", () => ({ getSmsSenderAddress: async () => "+14041000005" }));
vi.mock("@/lib/first-session/founder-group", () => ({ FOUNDER_PHONE_E164: "+14041000006" }));
vi.mock("@/lib/internal-review/send", () => ({ sendOwnerRequestAlert: emailAlert }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/provider/storefront-url", () => ({
  buildBookingUrl: (slug: string | null) => (slug ? `https://village.example.com/s/${slug}` : null),
}));

import { textFounder, willAlertText } from "@/lib/provider/text-founder";

const INPUT = {
  tenantId: "tenant-A",
  conversationId: "conv-1",
  ownerPhoneE164: "+19091000001",
  kind: "door_hangers" as const,
  details: "Spring cleanups, 10% off",
};

beforeEach(() => {
  vi.clearAllMocks();
  db.messageFindFirst.mockResolvedValue({ id: "turn-1" });
  db.eventFindFirst.mockResolvedValue(null);
  db.queryRaw.mockResolvedValue([
    { business_name: "EG Landscaping", slug: "eg-landscaping", first_name: "Ethan" },
  ]);
});

describe("willAlertText", () => {
  it("names the business, owner, number, wording and page", () => {
    const text = willAlertText({
      kind: "door_hangers",
      businessName: "EG Landscaping",
      firstName: "Ethan",
      ownerPhoneE164: "+19091000001",
      details: "Spring cleanups, 10% off",
      pageUrl: "https://village.example.com/s/eg-landscaping",
    });
    expect(text).toContain("EG Landscaping, Ethan ((909) 100-0001)");
    expect(text).toContain(
      'is interested in print with their QR code (door hangers or flyers). They said: "Spring cleanups, 10% off"',
    );
    expect(text).not.toMatch(/\$30|order/);
    expect(text).toContain("Booking page: https://village.example.com/s/eg-landscaping");
    expect(text).not.toContain("—");
  });

  it("asks for website setup with the address", () => {
    const text = willAlertText({
      kind: "existing_website",
      businessName: null,
      firstName: null,
      ownerPhoneE164: "+19091000001",
      details: "egland.com",
      pageUrl: null,
    });
    expect(text).toContain("An owner ((909) 100-0001) wants Village set up on their website: egland.com");
  });

  it("asks for a time to set up card payments", () => {
    const text = willAlertText({
      kind: "payments_setup",
      businessName: "JB's Property Maintenance",
      firstName: "Jimmy",
      ownerPhoneE164: "+19091000001",
      details: "yes, mornings work",
      pageUrl: null,
    });
    expect(text).toContain('wants a time with you to set up card payments. They said: "yes, mornings work"');
    expect(text).toContain("They were told you'll reach out to set up a time.");
  });
});

describe("textFounder", () => {
  it("texts Avery's cell from the Village line, once per owner message, and records it", async () => {
    send.mockResolvedValue({ status: "accepted", messageSid: "sid-1" });
    await expect(textFounder(INPUT)).resolves.toEqual({ status: "sent" });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        fromPhoneE164: "+14041000005",
        toPhoneE164: "+14041000006",
        idempotencyKey: "founder-alert:conv-1:turn-1:door_hangers",
      }),
    );
    expect(db.eventCreate.mock.calls[0]?.[0].data.metadata).toMatchObject({
      kind: "founder_alert",
      request: "door_hangers",
      delivered: "sms",
    });
  });

  it("does not text again for the same message", async () => {
    db.eventFindFirst.mockResolvedValue({ id: "evt" });
    await expect(textFounder(INPUT)).resolves.toEqual({ status: "already_sent" });
    expect(send).not.toHaveBeenCalled();
  });

  it("tries again when the earlier attempt reached nobody", async () => {
    send.mockResolvedValue({ status: "accepted", messageSid: "sid-2" });
    await textFounder(INPUT);
    const where = db.eventFindFirst.mock.calls[0]?.[0].where;
    expect(where.NOT).toEqual({ metadata: { path: ["delivered"], equals: "none" } });
  });

  it("emails Avery when the text fails", async () => {
    send.mockResolvedValue({ status: "failed", messageSid: "", error: "blocked" });
    emailAlert.mockResolvedValue(undefined);
    await expect(textFounder(INPUT)).resolves.toEqual({ status: "emailed" });
    expect(emailAlert.mock.calls[0]?.[0].body).toContain("Spring cleanups, 10% off");
    expect(db.eventCreate.mock.calls[0]?.[0].data.metadata.delivered).toBe("email");
  });
});
