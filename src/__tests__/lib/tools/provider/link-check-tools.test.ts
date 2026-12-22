import { beforeEach, describe, expect, it, vi } from "vitest";

const ctxMock = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const client = vi.hoisted(() => ({ fetchLinkCheck: vi.fn(), requestClaimLink: vi.fn() }));
const actorFindFirst = vi.hoisted(() => vi.fn());
const textFounder = vi.hoisted(() => vi.fn());

vi.mock("@/lib/context", () => ({ requireCtx: () => ctxMock.current }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/village/link-check-client", () => client);
vi.mock("@/lib/village/booking-page-client", () => ({
  isVillageCallError: (v: unknown) =>
    typeof v === "object" && v !== null && (v as { ok?: unknown }).ok === false,
}));
vi.mock("@/lib/prisma", () => ({ prisma: { actor: { findFirst: actorFindFirst } } }));
vi.mock("@/lib/provider/text-founder", () => ({ textFounder }));

import { getLinkCheck, sendClaimLink, textFounderTool } from "@/lib/tools/provider/link-check";

type Handler = { handler: (input: unknown, opts: unknown) => Promise<string> };
const run = (tool: unknown, input: unknown = {}) => (tool as Handler).handler(input, {});

const OWNER = {
  tenantId: "tenant-A",
  conversationId: "conv-1",
  mode: "provider_dm",
  channel: "sms",
  actorId: "actor-owner",
  role: "provider",
  participants: [],
  scopedToProviderProfileId: null,
};
const OWNER_PHONE = "+19091000001";

const CHECK = {
  businessName: "EG Landscaping",
  firstName: "Ethan",
  stage: "needs_claim_and_traffic",
  claim: {
    state: "unclaimed",
    claimedAt: null,
    openLinkExpiresAt: null,
    openLinkSentAt: null,
    canSendLink: true,
  },
  traffic: { hasTraffic: false, pageViews14d: 1, pageViews30d: 2, newBookings30d: 0, newLeads30d: 0 },
  bookingPage: {
    live: true,
    url: "https://village.example.com/s/eg-landscaping",
    qrImageUrl: "https://village.example.com/api/qr/s/eg-landscaping.png",
    qrSvgUrl: null,
  },
  websiteHelp: { name: "Avery", phoneE164: "+14041000006", email: null },
  doorHangerOffer: { quantity: 1000, priceCents: 3000 },
  talkingPoints: [
    { key: "claim_link", text: "Your page is built." },
    { key: "door_hangers", text: "We recommend door hangers." },
  ],
  claimFaq: [{ question: "Does it cost anything?", answer: "No." }],
};

beforeEach(() => {
  vi.clearAllMocks();
  ctxMock.current = OWNER;
  actorFindFirst.mockResolvedValue({ phoneE164: OWNER_PHONE });
});

describe("get_link_check", () => {
  it("lists the stage, page, QR, visitors, offer, talking points and FAQ", async () => {
    client.fetchLinkCheck.mockResolvedValue(CHECK);
    const text = await run(getLinkCheck);
    expect(client.fetchLinkCheck).toHaveBeenCalledWith("tenant-A");
    expect(text).toContain("Stage: needs_claim_and_traffic");
    expect(text).toContain("QR image: https://village.example.com/api/qr/s/eg-landscaping.png");
    expect(text).toContain("1 views in 14 days");
    expect(text).toContain("Door hanger offer: 1,000 for $30.");
    expect(text).toContain("- door_hangers: We recommend door hangers.");
    expect(text).toContain("Does it cost anything? No.");
  });

  it("refuses anyone but the owner in their own chat", async () => {
    ctxMock.current = { ...OWNER, mode: "customer_group", role: "homeowner" };
    expect(await run(getLinkCheck)).toMatch(/^FAILED/);
    expect(client.fetchLinkCheck).not.toHaveBeenCalled();
  });

  it("does not guess when Village can't answer", async () => {
    client.fetchLinkCheck.mockResolvedValue({ ok: false, status: 502, error: "down" });
    expect(await run(getLinkCheck)).toContain("Do not guess");
  });
});

describe("send_claim_link", () => {
  it("returns the link when Village made it for this owner's number", async () => {
    client.requestClaimLink.mockResolvedValue({
      claimUrl: "https://village.example.com/claim/abc",
      pageUrl: null,
      expiresAt: "2026-12-03T12:00:00.000Z",
      phoneE164: OWNER_PHONE,
    });
    const text = await run(sendClaimLink);
    expect(client.requestClaimLink).toHaveBeenCalledWith("tenant-A", OWNER_PHONE);
    expect(text).toMatch(/^OK/);
    expect(text).toContain("https://village.example.com/claim/abc");
  });

  it("withholds the link when the number on the account is someone else's", async () => {
    client.requestClaimLink.mockResolvedValue({
      claimUrl: "https://village.example.com/claim/abc",
      pageUrl: null,
      expiresAt: "2026-12-03T12:00:00.000Z",
      phoneE164: "+15555550123",
    });
    const text = await run(sendClaimLink);
    expect(text).toMatch(/^FAILED/);
    expect(text).not.toContain("/claim/abc");
  });

  it("only sends claim links by text", async () => {
    ctxMock.current = { ...OWNER, channel: "email" };
    expect(await run(sendClaimLink)).toMatch(/^FAILED: claim links only go by text/);
    expect(client.requestClaimLink).not.toHaveBeenCalled();
  });

  it("explains a refused number without a link", async () => {
    client.requestClaimLink.mockResolvedValue({ ok: false, status: 422, error: "wrong number" });
    expect(await run(sendClaimLink)).toContain("not the one on the account");
  });

  it("explains an already claimed page and the daily limit", async () => {
    client.requestClaimLink.mockResolvedValueOnce({ ok: false, status: 409, error: "claimed" });
    expect(await run(sendClaimLink)).toContain("already claimed");
    client.requestClaimLink.mockResolvedValueOnce({ ok: false, status: 429, error: "A few links went out today already." });
    expect(await run(sendClaimLink)).toContain("A few links went out today already.");
  });
});

describe("text_founder", () => {
  it("sends the owner's door hanger wording with their number", async () => {
    textFounder.mockResolvedValue({ status: "sent" });
    const text = await run(textFounderTool, { kind: "door_hangers", details: " Spring cleanups, 10% off " });
    expect(textFounder).toHaveBeenCalledWith({
      tenantId: "tenant-A",
      conversationId: "conv-1",
      ownerPhoneE164: OWNER_PHONE,
      kind: "door_hangers",
      details: "Spring cleanups, 10% off",
    });
    expect(text).toMatch(/^OK/);
    expect(text).toContain("Avery has it and will be in touch");
  });

  it("asks Avery for a time to set up card payments", async () => {
    textFounder.mockResolvedValue({ status: "sent" });
    const text = await run(textFounderTool, { kind: "payments_setup", details: "yes that would help" });
    expect(textFounder).toHaveBeenCalledWith(expect.objectContaining({ kind: "payments_setup" }));
    expect(text).toContain("Avery is going to reach out to set up a time");
  });

  it("never claims Avery got it when nothing went through", async () => {
    textFounder.mockResolvedValue({ status: "failed", error: "down" });
    const text = await run(textFounderTool, { kind: "existing_website", details: "egland.com" });
    expect(text).toMatch(/^FAILED/);
    expect(text).toContain("do not say it was sent");
  });

  it("refuses outside the owner's chat", async () => {
    ctxMock.current = { ...OWNER, mode: "crew_dm", role: "crew" };
    expect(await run(textFounderTool, { kind: "door_hangers", details: "Hi" })).toMatch(/^FAILED/);
    expect(textFounder).not.toHaveBeenCalled();
  });
});
