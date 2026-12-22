import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  send: vi.fn(),
  followUp: vi.fn(),
  findPick: vi.fn(),
  release: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/inngest", () => ({ inngest: { createFunction: vi.fn(() => ({})) } }));
vi.mock("@/lib/instant-quote/send-reply", () => ({
  INSTANT_QUOTE_REPLY_EVENT: "comms/instant-quote.reply",
  sendInstantQuoteReply: m.send,
  sendInstantQuoteHoldFollowUp: m.followUp,
}));
vi.mock("@/lib/instant-quote/free-reply-cap", () => ({ releaseFreeAgentReply: m.release }));
vi.mock("@/lib/delivery/dispatch-idempotency", () => ({ findIdempotentDispatch: vi.fn() }));
vi.mock("@/lib/instant-quote/time-pick", async (orig) => ({
  ...(await orig<typeof import("@/lib/instant-quote/time-pick")>()),
  findRecordedTimePick: m.findPick,
}));

import {
  runInstantQuoteReply,
  type InstantQuoteReplySteps,
} from "@/inngest/functions/instant-quote-reply";
import type { InstantQuoteReplyInput } from "@/lib/instant-quote/send-reply";
import type { InstantQuoteTimePickedEventData } from "@/lib/instant-quote/time-pick";

const LEAD_ID = "5a3e0000-0000-4000-8000-000000000005";
const INPUT: InstantQuoteReplyInput = {
  tenantId: "t1",
  conversationId: "c1",
  customerActorId: "a1",
  customerName: "Dana",
  customerPhoneE164: "+14045550123",
  estimate: "$450 to $585",
  services: ["house siding"],
  leadId: LEAD_ID,
  idempotencyKey: `instant-quote:${LEAD_ID}`,
};
const TUE_9 = { scheduledAt: "2026-10-27T09:00:00.000Z", label: "Tuesday at 9 AM" };
const picked = { data: { tenantId: "t1", leadId: LEAD_ID, ...TUE_9 } };

function steps(waits: Array<{ data: InstantQuoteTimePickedEventData } | null>) {
  const step = {
    run: vi.fn(async (_id: string, fn: () => Promise<unknown>) => fn()),
    waitForEvent: vi.fn(async () => waits.shift() ?? null),
  };
  return step as typeof step & InstantQuoteReplySteps;
}

const sent = (heldTime: string | null) => ({
  ok: true,
  messageId: "m1",
  duplicate: false,
  offeredTimes: [],
  heldTime,
});

beforeEach(() => {
  vi.clearAllMocks();
  m.findPick.mockResolvedValue(null);
  m.followUp.mockResolvedValue({ ok: true, messageId: "m2", duplicate: false });
});

describe("runInstantQuoteReply", () => {
  it("waits 60 seconds for this lead's pick, then sends one text with the hold", async () => {
    m.send.mockResolvedValue(sent(TUE_9.scheduledAt));
    const step = steps([picked]);

    const result = await runInstantQuoteReply(INPUT, step);

    expect(step.waitForEvent).toHaveBeenCalledTimes(1);
    expect(step.waitForEvent).toHaveBeenCalledWith("wait-for-time-pick", {
      event: "comms/instant-quote.time-picked",
      timeout: "60s",
      if: "async.data.leadId == event.data.leadId && async.data.tenantId == event.data.tenantId",
    });
    expect(m.send).toHaveBeenCalledWith(INPUT, { preferredTime: TUE_9 });
    expect(m.followUp).not.toHaveBeenCalled();
    expect(result).toMatchObject({ heldTime: TUE_9.scheduledAt });
  });

  it("skips the wait when the pick is already recorded", async () => {
    m.findPick.mockResolvedValue(TUE_9);
    m.send.mockResolvedValue(sent(TUE_9.scheduledAt));
    const step = steps([]);

    await runInstantQuoteReply(INPUT, step);

    expect(step.waitForEvent).not.toHaveBeenCalled();
    expect(m.send).toHaveBeenCalledWith(INPUT, { preferredTime: TUE_9 });
  });

  it("offers times after the wait, then follows up once on a late pick", async () => {
    m.send.mockResolvedValue(sent(null));
    // The late event only wakes the flow; the hold is read from the spine.
    m.findPick.mockResolvedValueOnce(null).mockResolvedValueOnce(TUE_9);
    const step = steps([null, picked]);

    const result = await runInstantQuoteReply(INPUT, step);

    expect(m.send).toHaveBeenCalledWith(INPUT, { preferredTime: null });
    expect(step.waitForEvent).toHaveBeenLastCalledWith(
      "wait-for-late-time-pick",
      expect.objectContaining({ timeout: "3h" }),
    );
    expect(m.followUp).toHaveBeenCalledWith(INPUT, TUE_9);
    expect(result.followUp).toEqual({ ok: true, messageId: "m2", duplicate: false });
  });

  it("checks the spine once more when the late wait times out", async () => {
    m.send.mockResolvedValue(sent(null));
    m.findPick.mockResolvedValueOnce(null).mockResolvedValueOnce(TUE_9);
    const step = steps([null, null]);

    await runInstantQuoteReply(INPUT, step);

    expect(m.followUp).toHaveBeenCalledWith(INPUT, TUE_9);
  });

  it("sends nothing more when the customer never picks or the text did not go out", async () => {
    m.send.mockResolvedValue(sent(null));
    await runInstantQuoteReply(INPUT, steps([null, null]));
    expect(m.followUp).not.toHaveBeenCalled();

    m.send.mockResolvedValue({ ok: false, reason: "sms_suppressed" });
    const step = steps([null]);
    await runInstantQuoteReply(INPUT, step);
    expect(step.waitForEvent).toHaveBeenCalledTimes(1);
    expect(m.followUp).not.toHaveBeenCalled();
  });

  it("booked in the form: one confirm text, no time offer, and a later pick event changes nothing", async () => {
    const hold = { ...TUE_9, holdId: "hold-1", via: "form" as const };
    m.findPick.mockResolvedValue(hold);
    m.send.mockResolvedValue(sent(TUE_9.scheduledAt));
    // A second pick event queued for this lead is never even listened for.
    const step = steps([picked]);

    const result = await runInstantQuoteReply(INPUT, step);

    expect(m.send).toHaveBeenCalledTimes(1);
    expect(m.send).toHaveBeenCalledWith(INPUT, { preferredTime: hold });
    expect(step.waitForEvent).not.toHaveBeenCalled();
    expect(m.followUp).not.toHaveBeenCalled();
    expect(result).toMatchObject({ heldTime: TUE_9.scheduledAt, offeredTimes: [] });
  });

  it("a late hold the customer made by replying to the text gets no follow-up", async () => {
    m.send.mockResolvedValue(sent(null));
    m.findPick
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...TUE_9, holdId: "hold-2", via: "text" });
    const step = steps([null, { data: { ...picked.data, via: "text", holdId: "hold-2" } }]);

    const result = await runInstantQuoteReply(INPUT, step);

    expect(m.followUp).not.toHaveBeenCalled();
    expect(result.followUp).toBeUndefined();
  });

  it("trusts the spine over the event payload when they disagree", async () => {
    m.send.mockResolvedValue(sent(null));
    // The event claims a quiz pick, but the hold on the spine came by text first.
    m.findPick
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...TUE_9, holdId: "hold-2", via: "text" });

    await runInstantQuoteReply(INPUT, steps([null, picked]));

    expect(m.followUp).not.toHaveBeenCalled();
  });

  it("a retried run neither waits again nor follows up again", async () => {
    m.send.mockResolvedValue({ ...sent(null), duplicate: true });
    const step = steps([null, picked]);

    await runInstantQuoteReply(INPUT, step);

    expect(step.waitForEvent).toHaveBeenCalledTimes(1);
    expect(m.followUp).not.toHaveBeenCalled();
  });

  it("does not wait when there is no lead to match a pick to", async () => {
    m.send.mockResolvedValue(sent(null));
    const step = steps([]);
    await runInstantQuoteReply({ ...INPUT, leadId: null }, step);
    expect(step.waitForEvent).not.toHaveBeenCalled();
    expect(m.findPick).not.toHaveBeenCalled();
  });

  it("gives the Free slot back when the reply did not go out", async () => {
    m.send.mockResolvedValue({ ok: false, reason: "sms_suppressed" });
    const step = steps([]);

    await runInstantQuoteReply({ ...INPUT, freeReplyLeadKey: LEAD_ID }, step);

    expect(m.release).toHaveBeenCalledWith({ tenantId: "t1", leadKey: LEAD_ID });
    expect(step.run.mock.calls.map((c) => c[0])).toContain("release-free-reply-slot");
  });

  it("keeps the Free slot once the reply was sent, and never releases unlimited replies", async () => {
    m.send.mockResolvedValue(sent(TUE_9.scheduledAt));
    await runInstantQuoteReply({ ...INPUT, freeReplyLeadKey: LEAD_ID }, steps([picked]));
    m.send.mockResolvedValue({ ok: false, reason: "sms_suppressed" });
    await runInstantQuoteReply(INPUT, steps([]));

    expect(m.release).not.toHaveBeenCalled();
  });
});
