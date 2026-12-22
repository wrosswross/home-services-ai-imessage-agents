import { beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeEventStore } from "./fake-event-store";

const m = vi.hoisted(() => ({
  store: null as unknown as ReturnType<typeof import("./fake-event-store").createFakeEventStore>,
  actorFind: vi.fn(),
  convFind: vi.fn(),
  taskFind: vi.fn(),
  taskUpdate: vi.fn(),
  commitmentCreate: vi.fn(),
  recordTaskEvent: vi.fn(),
  inngestSend: vi.fn(),
  notifyProvider: vi.fn(),
  deliverCustomerSms: vi.fn(),
  language: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findUnique: m.actorFind },
    conversation: { findUnique: m.convFind },
    conversationEvent: {
      findFirst: (args: never) => m.store.conversationEvent.findFirst(args),
      create: (args: never) => m.store.conversationEvent.create(args),
    },
    $transaction: (fn: never) => m.store.$transaction(fn),
    inboxTask: { findFirst: m.taskFind, update: m.taskUpdate },
    commitment: { create: m.commitmentCreate },
  },
}));
vi.mock("@/lib/inbox/record-storefront-lead", () => ({
  storefrontLeadBlooioSid: (t: string, a: string) => `storefront-lead:${t}:${a}`,
}));
vi.mock("@/lib/inbox/task-events", () => ({ recordTaskEvent: m.recordTaskEvent }));
vi.mock("@/lib/inngest", () => ({ inngest: { send: m.inngestSend } }));
vi.mock("@/lib/delivery/notify-provider", () => ({ notifyProvider: m.notifyProvider }));
vi.mock("@/lib/delivery/deliver-customer-sms", () => ({ deliverCustomerSms: m.deliverCustomerSms }));
vi.mock("@/lib/locale/preferred-language", () => ({ loadProviderPreferredLanguage: m.language }));
vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: vi.fn(async () => ({ businessName: "Peachtree", state: "GA" })),
}));
vi.mock("@/lib/scheduling/timezone", () => ({
  getProviderTimezone: vi.fn(async () => "America/New_York"),
}));

import { claimInstantQuoteHold } from "@/lib/instant-quote/hold-ledger";
import { receiveInstantQuoteTimePick } from "@/lib/instant-quote/receive-time-pick";

const TENANT = "5a3e0000-0000-4000-8000-000000000003";
const LEAD = "5a3e0000-0000-4000-8000-000000000005";
const INPUT = {
  tenantId: TENANT,
  leadId: LEAD,
  scheduledAt: "2026-10-27T09:00:00.000Z",
  label: "Tuesday at 9 AM",
  customerName: "Dana",
  customerPhone: "(404) 555-0123",
  estimate: "$450 to $585",
};
const WED_1 = { scheduledAt: "2026-10-28T13:00:00.000Z", label: "Wednesday at 1 PM" };

/** A hold placed earlier by the customer's text reply (request_quoted_time). */
const holdByText = (slot: { scheduledAt: string; label: string }) =>
  claimInstantQuoteHold({
    tenantId: TENANT,
    leadId: LEAD,
    conversationId: "conv-1",
    customerActorId: "actor-1",
    ...slot,
    startIso: "2026-10-28T13:00:00-04:00",
    estimate: "$450 to $585",
    via: "text",
  });

beforeEach(() => {
  vi.clearAllMocks();
  m.store = createFakeEventStore();
  m.actorFind.mockResolvedValue({ id: "actor-1" });
  m.convFind.mockResolvedValue({ id: "conv-1", tenantId: TENANT });
  m.taskFind.mockResolvedValue({ id: "task-1", metadata: { trigger: "storefront_lead" } });
  m.recordTaskEvent.mockResolvedValue(true);
  m.notifyProvider.mockResolvedValue({ ok: true });
  m.deliverCustomerSms.mockResolvedValue({ ok: true, channel: "sms", messageId: "msg-1" });
  m.language.mockResolvedValue("en");
});

describe("receiveInstantQuoteTimePick", () => {
  it("records the lead's one hold, wakes the text-back, updates the task, and asks the provider", async () => {
    const result = await receiveInstantQuoteTimePick(INPUT);

    expect(result).toEqual({
      ok: true,
      duplicate: false,
      providerNotified: true,
      taskId: "task-1",
      heldTime: { scheduledAt: INPUT.scheduledAt, label: INPUT.label },
    });
    expect(m.convFind).toHaveBeenCalledWith({
      where: { blooioSid: `storefront-lead:${TENANT}:actor-1` },
      select: { id: true, tenantId: true },
    });
    // Claimed under a per-lead lock.
    expect(m.store.locks[0]).toContain(`instant-quote-hold:${LEAD}`);
    const holds = m.store.holds();
    expect(holds).toHaveLength(1);
    expect(holds[0]).toMatchObject({
      conversationId: "conv-1",
      customerActorId: "actor-1",
      kind: "schedule_change",
      summary:
        "Customer requested Tue, Oct 27 at 9 AM (startIso 2026-10-27T09:00:00-04:00) from their " +
        "instant quote ($450 to $585). Tentative: not on the calendar until the provider confirms.",
      metadata: expect.objectContaining({
        source: "instant_quote_time_pick",
        leadId: LEAD,
        startIso: "2026-10-27T09:00:00-04:00",
        via: "form",
      }),
    });
    const holdId = holds[0]!.id;
    expect(m.inngestSend).toHaveBeenCalledWith({
      name: "comms/instant-quote.time-picked",
      id: `instant-quote-time-pick:${LEAD}`,
      data: {
        tenantId: TENANT,
        leadId: LEAD,
        scheduledAt: INPUT.scheduledAt,
        label: INPUT.label,
        holdId,
        via: "form",
      },
    });
    expect(m.recordTaskEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "task-1",
        kind: "external_outcome",
        body: "Dana asked for Tue, Oct 27 at 9 AM. Tentative until you confirm.",
      }),
    );
    expect(m.taskUpdate.mock.calls[0]![0].data.metadata).toMatchObject({
      trigger: "storefront_lead",
      requestedTime: { scheduledAt: INPUT.scheduledAt, startIso: "2026-10-27T09:00:00-04:00", holdId },
    });
    expect(m.commitmentCreate.mock.calls[0]![0].data).toMatchObject({
      madeBy: "village",
      conversationId: "conv-1",
    });
    expect(m.notifyProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          "Dana asked for Tuesday at 9 AM for their quote ($450 to $585). Reply to confirm and I'll put it on the calendar.",
        sourceConversationId: "conv-1",
        pendingFacts: expect.objectContaining({ conversation_focus_customer_actor_id: "actor-1" }),
      }),
    );
    expect(m.deliverCustomerSms).not.toHaveBeenCalled();
  });

  it("asks a Spanish-speaking provider in Spanish", async () => {
    m.language.mockResolvedValue("es");
    await receiveInstantQuoteTimePick(INPUT);
    expect(m.notifyProvider.mock.calls[0]![0].message).toBe(
      "Dana pidió el martes a las 9:00 para su cotización ($450 to $585). Responde para confirmar y lo pongo en el calendario.",
    );
  });

  it("is idempotent: a repeat pick creates no second hold and pings nobody", async () => {
    await receiveInstantQuoteTimePick(INPUT);
    vi.clearAllMocks();
    m.actorFind.mockResolvedValue({ id: "actor-1" });
    m.convFind.mockResolvedValue({ id: "conv-1", tenantId: TENANT });

    const again = await receiveInstantQuoteTimePick(INPUT);

    expect(again).toMatchObject({ ok: true, duplicate: true, providerNotified: false });
    expect(m.store.holds()).toHaveLength(1);
    expect(m.inngestSend).not.toHaveBeenCalled();
    expect(m.notifyProvider).not.toHaveBeenCalled();
    expect(m.commitmentCreate).not.toHaveBeenCalled();
    expect(m.deliverCustomerSms).not.toHaveBeenCalled();
  });

  it("a quiz pick after a time was held by text is a change request, never a second hold", async () => {
    await holdByText(WED_1);

    const result = await receiveInstantQuoteTimePick(INPUT);

    expect(result).toMatchObject({
      ok: true,
      duplicate: false,
      changeRequested: true,
      heldTime: WED_1,
    });
    expect(m.store.holds()).toHaveLength(1);
    expect(m.store.changes()).toHaveLength(1);
    expect(m.store.changes()[0]!.metadata).toMatchObject({
      leadId: LEAD,
      holdId: m.store.holds()[0]!.id,
      scheduledAt: INPUT.scheduledAt,
      via: "form",
    });
    // No wake-up, no new promise: nothing new was held.
    expect(m.inngestSend).not.toHaveBeenCalled();
    expect(m.commitmentCreate).not.toHaveBeenCalled();
    expect(m.notifyProvider.mock.calls[0]![0].message).toBe(
      "Dana already has Wednesday at 1 PM held for their quote and now asked for Tuesday at 9 AM instead. " +
        "Nothing new is on the calendar. Reply to move it to Tuesday at 9 AM, or to keep Wednesday at 1 PM.",
    );
    expect(m.deliverCustomerSms).toHaveBeenCalledWith(
      expect.objectContaining({
        phoneE164: "+14045550123",
        body:
          "Thanks, Dana. You already have Wednesday at 1 PM set aside with us, so we didn't book a second time. " +
          "We'll check whether Tuesday at 9 AM works instead and text you to confirm.",
        idempotencyKey: `instant-quote-hold-change:${LEAD}:${INPUT.scheduledAt}`,
      }),
    );

    // The same change again (a retry) re-texts no one.
    vi.clearAllMocks();
    m.actorFind.mockResolvedValue({ id: "actor-1" });
    m.convFind.mockResolvedValue({ id: "conv-1", tenantId: TENANT });
    expect(await receiveInstantQuoteTimePick(INPUT)).toMatchObject({ duplicate: true, changeRequested: true });
    expect(m.store.changes()).toHaveLength(1);
    expect(m.notifyProvider).not.toHaveBeenCalled();
    expect(m.deliverCustomerSms).not.toHaveBeenCalled();
  });

  it("the same time picked online after it was held by text is a no-op", async () => {
    await holdByText({ scheduledAt: INPUT.scheduledAt, label: INPUT.label });
    expect(await receiveInstantQuoteTimePick(INPUT)).toMatchObject({ ok: true, duplicate: true });
    expect(m.store.changes()).toHaveLength(0);
    expect(m.notifyProvider).not.toHaveBeenCalled();
  });

  it("refuses a pick it cannot tie to this tenant's customer thread", async () => {
    m.convFind.mockResolvedValue({ id: "conv-9", tenantId: "someone-else" });
    expect(await receiveInstantQuoteTimePick(INPUT)).toEqual({
      ok: false,
      reason: "conversation_not_found",
    });
    expect(await receiveInstantQuoteTimePick({ ...INPUT, customerPhone: null })).toEqual({
      ok: false,
      reason: "conversation_not_found",
    });
    expect(m.store.rows).toHaveLength(0);
  });

  it("still asks the provider when the event emit fails and there is no task", async () => {
    m.inngestSend.mockRejectedValue(new Error("inngest down"));
    m.taskFind.mockResolvedValue(null);
    const result = await receiveInstantQuoteTimePick(INPUT);
    expect(result).toMatchObject({ ok: true, taskId: null, providerNotified: true });
    expect(m.recordTaskEvent).not.toHaveBeenCalled();
  });
});
