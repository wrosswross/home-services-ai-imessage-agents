// The sweep's quote nudges go through the gateway once per
// lead, quote and day, on the right thread, and the owner is asked once.
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  conversationEvent: { findFirst: vi.fn(), create: vi.fn() },
  conversation: { findFirst: vi.fn() },
  inboxTask: { findFirst: vi.fn() },
  actor: { findUnique: vi.fn() },
  message: { findFirst: vi.fn() },
  providerPreferences: { findUnique: vi.fn() },
  customerSend: { findFirst: vi.fn() },
  $queryRaw: vi.fn(),
}));
const mocks = vi.hoisted(() => ({
  listFollowUpLeads: vi.fn(),
  deliverCustomerSms: vi.fn(),
  raiseGoneQuietTask: vi.fn(),
  findDirectThread: vi.fn(),
  ensureDirectThread: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/village/leads-client", () => ({ listFollowUpLeads: mocks.listFollowUpLeads }));
vi.mock("@/lib/delivery/deliver-customer-sms", () => ({ deliverCustomerSms: mocks.deliverCustomerSms }));
vi.mock("@/lib/delivery/direct-customer-thread", () => ({
  findDirectThreadForCustomer: mocks.findDirectThread,
  ensureDirectCustomerThread: mocks.ensureDirectThread,
}));
vi.mock("@/lib/scheduling/timezone", () => ({ getProviderTimezone: async () => "America/New_York" }));
vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: async () => ({ businessName: "Ridgeline Lawn & Wash" }),
}));
vi.mock("@/lib/leads/gone-quiet-task", async (orig) => ({
  ...(await orig<typeof import("@/lib/leads/gone-quiet-task")>()),
  raiseGoneQuietTask: mocks.raiseGoneQuietTask,
}));

import {
  findLeadFollowUpTenants,
  lastCustomerTextSince,
  leadNudgeKey,
  runLeadFollowUpsForTenant,
} from "@/lib/leads/lead-nudges";

const T = "11111111-1111-4111-8111-111111111111";
const lead = {
  id: "lead-1",
  customerId: "cust-1",
  customerName: "Tom Reyes",
  customerPhone: "+14045550101",
  open: true,
  stage: "quoted",
  status: "quoted",
  lastCustomerAt: null,
  serviceSummary: null,
  valueCents: 48000,
  quote: { id: "q-1", status: "sent", totalCents: 48000, sentAt: "2026-11-21T15:00:00.000Z", viewedAt: null, services: ["House Wash", "Driveway"] },
};
const marker = (iso: string) => ({ conversationId: "conv-1", customerActorId: "actor-1", createdAt: new Date(iso) });
type EventWhere = { where: { metadata: { path: string[]; equals: string } } };
const mirrored = new Set<string>();
const markersFor = (sent: Record<string, string>) =>
  db.conversationEvent.findFirst.mockImplementation(async ({ where }: EventWhere) => {
    if (where.metadata.path[0] === "leadNudgeKey") return mirrored.has(where.metadata.equals) ? { id: "e" } : null;
    const day = where.metadata.equals.split(":").at(-1)!;
    return sent[day] ? marker(sent[day]!) : null;
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listFollowUpLeads.mockResolvedValue({ ok: true, leads: [lead] });
  mirrored.clear();
  markersFor({});
  db.providerPreferences.findUnique.mockResolvedValue({ channelPolicy: {} });
  db.customerSend.findFirst.mockResolvedValue(null);
  db.conversationEvent.create.mockImplementation(async ({ data }: { data: { metadata: { leadNudgeKey?: string } } }) => {
    if (data.metadata.leadNudgeKey) mirrored.add(data.metadata.leadNudgeKey);
    return { id: "e" };
  });
  db.inboxTask.findFirst.mockResolvedValue(null);
  db.actor.findUnique.mockResolvedValue({ id: "actor-1" });
  db.message.findFirst.mockResolvedValue(null);
  db.conversation.findFirst.mockResolvedValue({ id: "conv-1" });
  mocks.findDirectThread.mockResolvedValue(null);
  mocks.deliverCustomerSms.mockResolvedValue({ ok: true, channel: "sms", messageId: "m-1" });
});

describe("runLeadFollowUpsForTenant", () => {
  it("sends the day 3 nudge through the gateway, tagged as Vinny's, under the lead nudge setting", async () => {
    let sent = false;
    db.conversationEvent.findFirst.mockImplementation(async ({ where }: EventWhere) => {
      if (where.metadata.path[0] === "leadNudgeKey") return mirrored.has(where.metadata.equals) ? { id: "e" } : null;
      return sent && where.metadata.equals.endsWith(":3") ? marker("2026-11-24T15:30:00.000Z") : null;
    });
    mocks.deliverCustomerSms.mockImplementation(async () => {
      sent = true;
      return { ok: true, channel: "sms", messageId: "m-1" };
    });
    const run = await runLeadFollowUpsForTenant(T, new Date("2026-11-24T15:30:00.000Z"));

    expect(run.nudged).toBe(1);
    expect(mocks.deliverCustomerSms).toHaveBeenCalledWith({
      tenantId: T,
      phoneE164: "+14045550101",
      body: "Hi Tom, it's Ridgeline Lawn & Wash. Just checking you got the quote for the house wash and driveway. Do you have any questions about it?",
      idempotencyKey: leadNudgeKey("lead-1", "q-1", 3),
      messageType: "leadQuoteNudges",
      customerId: "cust-1",
      leadActor: "vinny",
    });
    expect(db.conversation.findFirst.mock.calls[0]![0].where).toMatchObject({ tenantId: T, mode: "customer_group" });
    expect(db.conversationEvent.create.mock.calls[0]![0].data).toMatchObject({
      conversationId: "conv-1",
      metadata: { leadId: "lead-1", leadEvent: "quote_nudge", day: 3 },
    });
  });

  it("reads the owner's nudge toggle first: off means no gateway call at all", async () => {
    db.providerPreferences.findUnique.mockResolvedValue({ channelPolicy: { customerCommunication: { leadQuoteNudges: false } } });
    const run = await runLeadFollowUpsForTenant(T, new Date("2026-11-24T15:30:00.000Z"));
    expect(run).toMatchObject({ nudged: 0, skipped: 1 });
    expect(mocks.deliverCustomerSms).not.toHaveBeenCalled();
    expect(db.customerSend.findFirst).not.toHaveBeenCalled();
  });

  it("waits for tomorrow after the gateway did not send the nudge earlier today", async () => {
    // 10:30 AM Eastern: suppressed at 10:00 AM the same local day.
    db.customerSend.findFirst.mockResolvedValue({ createdAt: new Date("2026-11-24T15:00:00.000Z") });
    const run = await runLeadFollowUpsForTenant(T, new Date("2026-11-24T15:30:00.000Z"));
    expect(run).toMatchObject({ nudged: 0, skipped: 1 });
    expect(mocks.deliverCustomerSms).not.toHaveBeenCalled();
    expect(db.customerSend.findFirst.mock.calls[0]![0].where).toMatchObject({
      tenantId: T,
      status: { not: "sent" },
      payload: { path: ["sms", "idempotencyKey"], equals: leadNudgeKey("lead-1", "q-1", 3) },
    });
  });

  it("tries again the next local day", async () => {
    db.customerSend.findFirst.mockResolvedValue({ createdAt: new Date("2026-11-24T22:00:00.000Z") });
    const run = await runLeadFollowUpsForTenant(T, new Date("2026-11-25T15:30:00.000Z"));
    expect(run.nudged).toBe(1);
  });

  it("writes the Vinny nudged line once a deferred nudge went, and only once", async () => {
    mocks.deliverCustomerSms.mockResolvedValue({ ok: true, channel: "sms", messageId: "q", queued: true });
    await runLeadFollowUpsForTenant(T, new Date("2026-11-24T15:30:00.000Z"));
    expect(db.conversationEvent.create).not.toHaveBeenCalled();

    // The gateway sent it at the end of quiet hours; the next sweeps see the marker.
    markersFor({ "3": "2026-11-25T14:00:00.000Z" });
    await runLeadFollowUpsForTenant(T, new Date("2026-11-25T15:30:00.000Z"));
    await runLeadFollowUpsForTenant(T, new Date("2026-11-25T16:00:00.000Z"));
    const lines = db.conversationEvent.create.mock.calls.filter(
      (c) => (c[0] as { data: { metadata: { leadEvent?: string } } }).data.metadata.leadEvent === "quote_nudge",
    );
    expect(lines).toHaveLength(1);
  });

  it("sends on the lead's direct thread when the owner uses direct first replies", async () => {
    mocks.findDirectThread.mockResolvedValue({ conversationId: "direct-1", marker: {} });
    await runLeadFollowUpsForTenant(T, new Date("2026-11-24T15:30:00.000Z"));
    expect(mocks.deliverCustomerSms.mock.calls[0]![0]).toMatchObject({ directConversationId: "direct-1" });
    expect(mocks.ensureDirectThread).not.toHaveBeenCalled();
  });

  it("never opens a group just for a nudge: one 1:1 text instead", async () => {
    db.conversation.findFirst.mockResolvedValueOnce(null);
    mocks.ensureDirectThread.mockResolvedValue({ ok: true, conversationId: "dm-1" });
    await runLeadFollowUpsForTenant(T, new Date("2026-11-24T15:30:00.000Z"));
    expect(mocks.deliverCustomerSms.mock.calls[0]![0]).toMatchObject({ directConversationId: "dm-1" });
  });

  it("skips the nudge when there is no safe 1:1 thread and no open group", async () => {
    db.conversation.findFirst.mockResolvedValueOnce(null);
    mocks.ensureDirectThread.mockResolvedValue({ ok: false, reason: "customer_not_homeowner" });
    const run = await runLeadFollowUpsForTenant(T, new Date("2026-11-24T15:30:00.000Z"));
    expect(run).toMatchObject({ nudged: 0, skipped: 1 });
    expect(mocks.deliverCustomerSms).not.toHaveBeenCalled();
  });

  it("does not nudge a customer who texted the business back", async () => {
    db.message.findFirst.mockResolvedValue({ createdAt: new Date("2026-11-23T14:00:00.000Z") });
    const run = await runLeadFollowUpsForTenant(T, new Date("2026-11-24T15:30:00.000Z"));
    expect(run.nudged).toBe(0);
    expect(mocks.deliverCustomerSms).not.toHaveBeenCalled();
  });

  it("does not send a nudge twice", async () => {
    markersFor({ "3": "2026-11-24T15:30:00.000Z" });
    const run = await runLeadFollowUpsForTenant(T, new Date("2026-11-25T15:30:00.000Z"));
    expect(run.nudged).toBe(0);
    expect(mocks.deliverCustomerSms).not.toHaveBeenCalled();
  });

  it("asks the owner two days after the day 7 nudge went, worded from what went", async () => {
    markersFor({ "3": "2026-11-24T15:30:00.000Z", "7": "2026-11-28T15:30:00.000Z" });
    mocks.raiseGoneQuietTask.mockResolvedValue({ ok: true, taskId: "task-1" });
    const run = await runLeadFollowUpsForTenant(T, new Date("2026-11-30T15:30:00.000Z"));
    expect(run.askedOwner).toBe(1);
    expect(mocks.raiseGoneQuietTask).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: T, quietDays: 9, nudges: 2, conversationId: "conv-1", customerActorId: "actor-1" }),
    );
  });

  it("puts the item on the business's own thread when the nudge went out on a house-tenant thread", async () => {
    markersFor({ "3": "2026-11-24T15:30:00.000Z", "7": "2026-11-28T15:30:00.000Z" });
    db.conversation.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "conv-group" });
    mocks.raiseGoneQuietTask.mockResolvedValue({ ok: true, taskId: "task-1" });
    await runLeadFollowUpsForTenant(T, new Date("2026-11-30T15:30:00.000Z"));
    expect(db.conversation.findFirst.mock.calls[0]![0].where).toMatchObject({ id: "conv-1", tenantId: T });
    expect(mocks.raiseGoneQuietTask).toHaveBeenCalledWith(expect.objectContaining({ conversationId: "conv-group" }));
  });

  it("does not ask the owner again once asked", async () => {
    markersFor({ "3": "2026-11-24T15:30:00.000Z", "7": "2026-11-28T15:30:00.000Z" });
    db.inboxTask.findFirst.mockResolvedValue({ id: "task-1" });
    const run = await runLeadFollowUpsForTenant(T, new Date("2026-12-02T15:30:00.000Z"));
    expect(run.askedOwner).toBe(0);
    expect(mocks.raiseGoneQuietTask).not.toHaveBeenCalled();
    expect(db.inboxTask.findFirst.mock.calls[0]![0]).toMatchObject({
      where: {
        kind: "lead_gone_quiet",
        AND: [
          { metadata: { path: ["leadId"], equals: "lead-1" } },
          { metadata: { path: ["quoteId"], equals: "q-1" } },
        ],
      },
      orderBy: { createdAt: "desc" },
    });
  });

  it("does nothing when Village can't be reached or for the house tenant", async () => {
    mocks.listFollowUpLeads.mockResolvedValue({ ok: false, status: 502, code: "unreachable", error: "x", body: {} });
    expect(await runLeadFollowUpsForTenant(T)).toEqual({ nudged: 0, askedOwner: 0, skipped: 0 });
    expect(await runLeadFollowUpsForTenant("00000000-0000-0000-0000-000000000000")).toEqual({
      nudged: 0,
      askedOwner: 0,
      skipped: 0,
    });
  });
});

describe("lastCustomerTextSince", () => {
  it("looks only at this business's threads, including a linked shared-number thread", async () => {
    await lastCustomerTextSince(T, "+14045550101", new Date("2026-11-21T15:00:00.000Z"));
    expect(db.message.findFirst.mock.calls[0]![0].where).toMatchObject({
      direction: "inbound",
      authorActorId: "actor-1",
      conversation: { OR: [{ tenantId: T }, { linkedProviderProfileId: T }] },
    });
  });
});

describe("findLeadFollowUpTenants", () => {
  it("is empty until Village's leads table exists", async () => {
    db.$queryRaw.mockRejectedValue(new Error('relation "public.provider_leads" does not exist'));
    expect(await findLeadFollowUpTenants()).toEqual([]);
  });
});
