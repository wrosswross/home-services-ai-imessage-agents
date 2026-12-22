// Ask Vinny about a lead, and close it in chat with Undo.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findLeads: vi.fn(),
  setLeadStatus: vi.fn(),
  restoreLead: vi.fn(),
  loadSentNudges: vi.fn(),
  resolveGoneQuietTasks: vi.fn(async () => 1),
  actorFind: vi.fn(),
  conversationFind: vi.fn(),
  eventCreate: vi.fn(),
}));

vi.mock("@/lib/context", () => ({
  requireCtx: () => ({ tenantId: "tenant-A", conversationId: "conv-owner" }),
  ctxStore: { run: vi.fn((_ctx: unknown, fn: () => unknown) => fn()) },
}));
vi.mock("@/lib/village/leads-client", async (orig) => ({
  ...(await orig<typeof import("@/lib/village/leads-client")>()),
  findLeads: mocks.findLeads,
  setLeadStatus: mocks.setLeadStatus,
  restoreLead: mocks.restoreLead,
}));
vi.mock("@/lib/leads/lead-nudges", () => ({ loadSentNudges: mocks.loadSentNudges }));
vi.mock("@/lib/leads/gone-quiet-task", () => ({ resolveGoneQuietTasks: mocks.resolveGoneQuietTasks }));
vi.mock("@/lib/tools/shared/card-copy", async (orig) => ({
  ...(await orig<typeof import("@/lib/tools/shared/card-copy")>()),
  loadCardLanguage: async () => "en",
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findUnique: mocks.actorFind },
    conversation: { findFirst: mocks.conversationFind },
    conversationEvent: { create: mocks.eventCreate },
  },
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { getLead } from "@/lib/tools/provider/get-lead";
import { setLeadStatus } from "@/lib/tools/provider/set-lead-status";
import { undoLeadStatus } from "@/lib/tools/provider/undo-lead-status";
import { decodeLeadUndoRef } from "@/lib/tools/provider/lead-undo-ref";
import { runWithInboundTransportId } from "@/lib/tools/inbound-transport";
import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";
import type { LeadView } from "@/lib/village/leads-client";

type Handler = { handler: (i: unknown, o: unknown) => Promise<unknown> };
const run = async (tool: unknown, input: unknown) =>
  normalizeToolHandlerResult(await (tool as Handler).handler(input, {}));

const chris = (extra: Partial<LeadView> = {}): LeadView => ({
  id: LEAD_ID,
  customerId: "cust-1",
  customerName: "Chris Patel",
  customerPhone: "+14045550101",
  source: "text",
  sourceDetail: null,
  serviceSummary: "Roof soft wash",
  valueCents: 65000,
  valueKind: "one_time",
  createdAt: "2026-11-17T23:05:00.000Z",
  status: "quoted",
  stage: "quoted",
  stageAt: "2026-11-18T01:12:00.000Z",
  byHand: false,
  open: true,
  outcome: null,
  outcomeReason: null,
  outcomeNote: null,
  outcomeAt: null,
  bookedAt: null,
  quote: {
    id: "q-1",
    status: "viewed",
    totalCents: 65000,
    sentAt: "2026-11-18T01:12:00.000Z",
    viewedAt: "2026-11-18T14:00:00.000Z",
    services: ["Roof soft wash"],
  },
  lastCustomerAt: "2026-11-17T23:05:00.000Z",
  lastMove: { at: "2026-11-24T15:00:00.000Z", by: "vinny", text: "Nudged by text" },
  history: [
    { kind: "outbound_text", actor: "vinny", stage: null, outcome: null, outcomeReason: null, text: "x", at: "2026-11-20T15:00:00.000Z" },
    { kind: "outbound_text", actor: "vinny", stage: null, outcome: null, outcomeReason: null, text: "y", at: "2026-11-24T15:00:00.000Z" },
  ],
  ...extra,
});

const CHANGE_ID = "55555555-5555-4555-8555-555555555555";
const LEAD_ID = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.loadSentNudges.mockResolvedValue(
    new Map([
      [3, { createdAt: new Date("2026-11-20T15:00:00.000Z") }],
      [7, { createdAt: new Date("2026-11-24T15:00:00.000Z") }],
    ]),
  );
  mocks.actorFind.mockResolvedValue({ id: "actor-1" });
  mocks.conversationFind.mockResolvedValue({ id: "conv-cust", tenantId: "tenant-A" });
});

describe("get_lead", () => {
  it("reads back where the lead stands with a record card", async () => {
    mocks.findLeads.mockResolvedValue({ ok: true, leads: [chris()] });
    const out = await run(getLead, { customerName: "chris patel" });
    expect(mocks.findLeads).toHaveBeenCalledWith("tenant-A", { name: "chris patel", includeClosed: false });
    expect(out.text).toContain("Status: quoted");
    expect(out.text).toContain("Quote: $650 sent Nov 18, opened Nov 18");
    expect(out.text).toContain("Vinny nudged by text: Nov 20 and Nov 24");
    expect(out.ui).toMatchObject({ kind: "record", entity: "customer", id: "cust-1", title: "Chris Patel", status: "Quoted", amountCents: 65000 });
  });

  it("says so when there is no open lead", async () => {
    mocks.findLeads.mockResolvedValue({ ok: true, leads: [] });
    expect((await run(getLead, { customerName: "Nobody" })).text).toMatch(/No open lead for Nobody/);
  });
});

describe("set_lead_status", () => {
  it("closes the lead as declined with a reason and offers Undo", async () => {
    mocks.findLeads.mockResolvedValue({ ok: true, leads: [chris()] });
    mocks.setLeadStatus.mockResolvedValue({
      ok: true,
      before: { status: "quoted", outcomeReason: null, outcomeNote: null, byHand: false, outcomeAt: null, customerLeadOnly: true },
      change: { id: CHANGE_ID, at: "2026-11-27T15:00:00.000Z" },
      lead: chris({ status: "declined", outcome: "declined", outcomeReason: "competitor", open: false }),
    });
    const out = await runWithInboundTransportId("app:msg-1", () =>
      run(setLeadStatus, { customerName: "Chris Patel", status: "declined", reason: "competitor" }),
    );

    expect(mocks.setLeadStatus).toHaveBeenCalledWith(
      "tenant-A",
      LEAD_ID,
      { status: "declined", reason: "competitor", note: null },
      expect.stringMatching(/^comms:leads\.status:/),
    );
    expect(out.text).toContain("Done: Chris Patel is declined: went with someone else.");
    const ui = out.ui as { quickReply: { label: string; prompt: string } };
    expect(ui).toMatchObject({ kind: "record", status: "Declined" });
    expect(ui.quickReply.label).toBe("Undo");
    expect(ui.quickReply.prompt).toMatch(/^Undo that\. Put Chris Patel's lead back to Quoted\. \[lead-undo:/);
    expect(decodeLeadUndoRef(ui.quickReply.prompt)).toEqual({
      leadId: LEAD_ID,
      changeId: CHANGE_ID,
      expectedStatus: "declined",
      prior: { status: "quoted", outcomeReason: null, outcomeNote: null, byHand: false, outcomeAt: null, customerLeadOnly: true },
    });
    expect(mocks.resolveGoneQuietTasks).toHaveBeenCalledWith("tenant-A", LEAD_ID);
    expect(mocks.eventCreate.mock.calls[0]![0].data).toMatchObject({
      conversationId: "conv-cust",
      customerActorId: "actor-1",
      kind: "status_change",
      metadata: { leadId: LEAD_ID, leadEvent: "status_set", status: "declined" },
    });
  });

  it("mirrors the close on a shared-number thread linked to the business (house tenant)", async () => {
    const HOUSE = "00000000-0000-0000-0000-000000000000";
    mocks.conversationFind.mockResolvedValue({ id: "conv-house", tenantId: HOUSE });
    mocks.findLeads.mockResolvedValue({ ok: true, leads: [chris()] });
    mocks.setLeadStatus.mockResolvedValue({
      ok: true,
      before: { status: "quoted", outcomeReason: null, outcomeNote: null },
      lead: chris({ status: "unresponsive", outcome: "unresponsive", open: false }),
    });
    await run(setLeadStatus, { customerName: "Chris Patel", status: "unresponsive" });
    expect(mocks.conversationFind.mock.calls[0]![0].where.OR).toEqual([
      { tenantId: "tenant-A" },
      { linkedProviderProfileId: "tenant-A" },
    ]);
    expect(mocks.eventCreate.mock.calls[0]![0].data).toMatchObject({ tenantId: HOUSE, conversationId: "conv-house" });
  });

  it("keys each turn and each state of the lead, so close, Undo, close again goes through", async () => {
    mocks.findLeads.mockResolvedValue({ ok: true, leads: [chris()] });
    mocks.setLeadStatus.mockResolvedValue({ ok: true, before: null, change: null, lead: chris({ status: "unresponsive", open: false }) });
    const input = { customerName: "Chris Patel", status: "unresponsive" };
    await runWithInboundTransportId("app:1", () => run(setLeadStatus, input));
    await runWithInboundTransportId("app:1", () => run(setLeadStatus, input));
    await runWithInboundTransportId("app:2", () => run(setLeadStatus, input));
    mocks.findLeads.mockResolvedValue({ ok: true, leads: [chris({ stageAt: "2026-11-28T00:00:00.000Z" })] });
    await runWithInboundTransportId("app:2", () => run(setLeadStatus, input));
    const keys = mocks.setLeadStatus.mock.calls.map((c) => c[3]);
    expect(keys[0]).toBe(keys[1]);
    expect(new Set(keys).size).toBe(3);
  });

  it("set, Undo, set in one turn sends a new key for the second set", async () => {
    mocks.findLeads.mockResolvedValue({ ok: true, leads: [chris()] });
    mocks.setLeadStatus.mockResolvedValue({ ok: true, before: null, change: null, lead: chris({ status: "unresponsive", open: false }) });
    mocks.restoreLead.mockResolvedValue({ ok: true, lead: chris() });
    const { encodeLeadUndoRef } = await import("@/lib/tools/provider/lead-undo-ref");
    const ref = encodeLeadUndoRef({
      leadId: LEAD_ID,
      changeId: CHANGE_ID,
      expectedStatus: "unresponsive",
      prior: { status: "quoted", outcomeReason: null, outcomeNote: null, byHand: false, outcomeAt: null },
    });
    const input = { customerName: "Chris Patel", status: "unresponsive" };
    await runWithInboundTransportId("app:9", async () => {
      await run(setLeadStatus, input);
      await run(undoLeadStatus, { ref });
      await run(setLeadStatus, input);
    });
    const [first, second] = mocks.setLeadStatus.mock.calls.map((c) => c[3]);
    expect(first).not.toBe(second);
  });

  it("asks which person when the name matches more than one", async () => {
    mocks.findLeads.mockResolvedValue({ ok: true, leads: [chris(), chris({ id: "lead-2", customerName: "Chris Doyle" })] });
    const out = await run(setLeadStatus, { customerName: "Chris", status: "unresponsive" });
    expect(out.text).toMatch(/More than one person matches/);
    expect(mocks.setLeadStatus).not.toHaveBeenCalled();
  });

  it("has no 'lost' status", () => {
    const schema = (setLeadStatus as unknown as { parameters: { safeParse: (v: unknown) => { success: boolean } } }).parameters;
    expect(schema.safeParse({ customerName: "Chris", status: "lost" }).success).toBe(false);
  });
});

describe("undo_lead_status", () => {
  const ref = (prompt: string) => prompt.slice(prompt.indexOf("[lead-undo:"));
  const encoded = async () => {
    const { encodeLeadUndoRef } = await import("@/lib/tools/provider/lead-undo-ref");
    return encodeLeadUndoRef({
      leadId: LEAD_ID,
      changeId: CHANGE_ID,
      expectedStatus: "declined",
      prior: { status: "quoted", outcomeReason: null, outcomeNote: null, byHand: false, outcomeAt: null },
    });
  };

  it("restores exactly the prior state the card carried", async () => {
    mocks.restoreLead.mockResolvedValue({ ok: true, lead: chris() });
    const out = await run(undoLeadStatus, { ref: ref(`Undo that. ${await encoded()}`) });
    expect(mocks.restoreLead).toHaveBeenCalledWith(
      "tenant-A",
      LEAD_ID,
      {
        changeId: CHANGE_ID,
        expectedStatus: "declined",
        prior: { status: "quoted", outcomeReason: null, outcomeNote: null, byHand: false, outcomeAt: null },
      },
      expect.stringMatching(/^comms:leads\.restore:/),
    );
    expect(out.text).toContain("Undone: Chris Patel is back to quoted.");
  });

  it("says so and changes nothing when the lead moved on (a booking)", async () => {
    mocks.restoreLead.mockResolvedValue({
      ok: false,
      status: 409,
      code: "invalid",
      error: "moved on",
      body: { reason: "state_changed", currentStatus: "booked" },
    });
    const out = await run(undoLeadStatus, { ref: await encoded() });
    expect(out.text).toMatch(/^Can't undo: the lead moved on since then \(it's booked now\)\. Nothing was changed\./);
  });

  it("refuses a reference it can't read, without calling Village", async () => {
    const out = await run(undoLeadStatus, { ref: "[lead-undo:bm90LWpzb24]" });
    expect(out.text).toMatch(/can't be read/);
    expect(mocks.restoreLead).not.toHaveBeenCalled();
  });
});

