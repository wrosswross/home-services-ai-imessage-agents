// The funnel chat card from village's
// signed lead-funnel route.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ callRecords: vi.fn() }));

vi.mock("@/lib/context", () => ({
  requireCtx: () => ({ tenantId: "tenant-A", conversationId: "conv-owner" }),
  ctxStore: { run: vi.fn((_ctx: unknown, fn: () => unknown) => fn()) },
}));
vi.mock("@/lib/village/records-client", () => ({ callRecords: mocks.callRecords }));
vi.mock("@/lib/tools/shared/card-copy", async (orig) => ({
  ...(await orig<typeof import("@/lib/tools/shared/card-copy")>()),
  loadCardLanguage: async () => "en",
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { getLeadFunnelTool } from "@/lib/tools/provider/get-lead-funnel";
import { buildLeadFunnelCard, leadSourceLabel } from "@/lib/tools/shared/funnel-card";
import { CardPayloadSchema } from "@/lib/tools/shared/card-payload";
import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";
import { LeadFunnelSchema, type LeadFunnel } from "@/lib/village/lead-funnel-client";

const src = (source: string, leads: number, booked: number, closed: number) => ({
  source,
  leads,
  booked,
  closed,
  stillOpen: leads - booked - closed,
  collectedCents: 0,
});

// Ridgeline, November so far.
const RIDGELINE: LeadFunnel = {
  asOf: "2026-11-26T20:00:00.000Z",
  from: "2026-11-01T04:00:00.000Z",
  monthKey: "2026-11",
  leads: 22,
  quoted: 14,
  booked: 7,
  bookRatePercent: 32,
  stillOpen: 11,
  stillOpenValueCents: 625000,
  closed: 4,
  collectedCents: 410000,
  bySource: [
    src("phone_call", 2, 0, 0),
    src("instant_quote", 9, 3, 1),
    src("text", 6, 1, 2),
    src("door_knock", 4, 2, 1),
    src("referral", 1, 1, 0),
  ],
  closeReasons: { declined: 2, unresponsive: 2, declinedBy: { price: 1, competitor: 1, timing: 0, other: 0, unspecified: 0 } },
  notLeads: 1,
};

const EMPTY: LeadFunnel = {
  ...RIDGELINE,
  leads: 0,
  quoted: 0,
  booked: 0,
  bookRatePercent: null,
  stillOpen: 0,
  stillOpenValueCents: 0,
  closed: 0,
  collectedCents: 0,
  bySource: [],
  notLeads: 0,
};

beforeEach(() => vi.clearAllMocks());

describe("buildLeadFunnelCard", () => {
  it("matches the board: 7 booked of 22, 32%, top sources by leads", () => {
    const card = buildLeadFunnelCard(RIDGELINE);
    expect(card).toMatchObject({
      v: 1,
      kind: "funnel",
      label: "Leads",
      periodLabel: "November so far",
      leads: 22,
      booked: 7,
      bookRatePercent: 32,
      open: { screen: "analytics_leads" },
      quickReply: { label: "Why did leads close?", prompt: "Why did my leads close this month?" },
    });
    expect(card!.sources).toEqual([
      { label: "Instant quote", leads: 9, booked: 3, closed: 1 },
      { label: "Texted Vinny", leads: 6, booked: 1, closed: 2 },
      { label: "Door knock", leads: 4, booked: 2, closed: 1 },
      { label: "Phone call", leads: 2, booked: 0, closed: 0 },
      { label: "Referral", leads: 1, booked: 1, closed: 0 },
    ]);
    expect(CardPayloadSchema.safeParse(card).success).toBe(true);
  });

  it("shows at most five sources, labels sources in Spanish, and has no quick reply with nothing closed", () => {
    const many: LeadFunnel = {
      ...RIDGELINE,
      closed: 0,
      bySource: [...RIDGELINE.bySource.map((s) => ({ ...s, closed: 0, stillOpen: s.leads - s.booked })), src("lead_ad", 1, 0, 0)],
    };
    const card = buildLeadFunnelCard(many, "es");
    expect(card!.sources).toHaveLength(5);
    expect(card!.sources[0]!.label).toBe("Cotización al instante");
    expect(card!.periodLabel).toBe("Noviembre hasta hoy");
    expect(card).not.toHaveProperty("quickReply");
  });

  it("names Facebook ad and Instagram ad as two sources, like Analytics", () => {
    expect(leadSourceLabel("facebook_ad")).toBe("Facebook ad");
    expect(leadSourceLabel("instagram_ad", "es")).toBe("Anuncio de Instagram");
    expect(leadSourceLabel("facebook_ad", "uk")).toBe("Реклама у Facebook");
    expect(leadSourceLabel("lead_ad")).toBe("Lead ad");
  });

  it("draws no card for a month with no leads, so the app never shows 0 booked of 0", () => {
    expect(buildLeadFunnelCard(EMPTY)).toBeNull();
  });
});

describe("get_lead_funnel", () => {
  const handler = (getLeadFunnelTool as unknown as { handler: (i: unknown, o: unknown) => Promise<unknown> }).handler;

  it("reads village's signed lead-funnel route and returns the card with the numbers in words", async () => {
    mocks.callRecords.mockResolvedValue({ ok: true, status: 200, replayed: false, body: { contractVersion: 1, ok: true, ...RIDGELINE } });
    const out = normalizeToolHandlerResult(await handler({}, {}));
    expect(mocks.callRecords).toHaveBeenCalledWith({ tenantId: "tenant-A", method: "GET", path: "/lead-funnel" });
    expect(out.text).toContain("Leads, November so far (from 2026-11-01): 22 leads, 14 got a quote, 7 booked.");
    expect(out.text).toContain("Still open: 11, worth $6,250 if they book.");
    expect(out.text).toContain("- Door knock: 2 / 1 / 1 of 4");
    expect(out.text).toContain("Not leads (left out of every count): 1.");
    expect(out.ui).toMatchObject({ kind: "funnel", leads: 22 });
  });

  it("answers with village's 'No leads in this period' and no card when there are none", async () => {
    mocks.callRecords.mockResolvedValue({ ok: true, status: 200, replayed: false, body: { contractVersion: 1, ok: true, ...EMPTY } });
    const out = normalizeToolHandlerResult(await handler({}, {}));
    expect(out.text).toMatch(/^No leads in this period \(November so far, from 2026-11-01\)\./);
    expect(out.text).not.toContain("0 booked");
    expect(out.ui).toBeUndefined();
  });

  it("says it could not load when Village is down or off contract", async () => {
    mocks.callRecords.mockResolvedValue({ ok: false, status: 502, code: "unreachable", error: "x", body: {} });
    expect(normalizeToolHandlerResult(await handler({}, {})).text).toMatch(/could not load/);
    mocks.callRecords.mockResolvedValue({ ok: true, status: 200, replayed: false, body: { contractVersion: 1, ok: true, leads: "lots" } });
    expect(normalizeToolHandlerResult(await handler({}, {})).text).toMatch(/could not load/);
  });

  it("parses the shape village's route returns", () => {
    expect(LeadFunnelSchema.safeParse(RIDGELINE).success).toBe(true);
  });
});
