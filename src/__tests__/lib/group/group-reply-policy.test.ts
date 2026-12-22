// Who may speak in a group with the owner and a customer.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  conversationFindFirst: vi.fn(),
  messageFindFirst: vi.fn(),
  messageFindMany: vi.fn(),
  inngestSend: vi.fn(),
  businessHours: vi.fn(),
  muted: vi.fn(),
  setMuted: vi.fn(),
  reschedule: vi.fn(),
  createTask: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: { findFirst: mocks.conversationFindFirst },
    message: { findFirst: mocks.messageFindFirst, findMany: mocks.messageFindMany },
  },
}));
vi.mock("@/inngest/client", () => ({ inngest: { send: mocks.inngestSend } }));
vi.mock("@/lib/delivery/proactive-sms-budget", () => ({ isWithinProactiveSendHours: mocks.businessHours }));
vi.mock("@/lib/inbox/delegate-context", () => ({ buildInboxDelegateContext: vi.fn(async () => ({ source: "inbox_delegate" })) }));
vi.mock("@/lib/group/group-mute", () => ({ isGroupMuted: mocks.muted, setGroupMuted: mocks.setMuted }));
vi.mock("@/lib/calendar/reschedule-request-context", () => ({
  loadLinkedRescheduleRequest: mocks.reschedule,
  isActiveLinkedReschedule: (r: unknown) => r !== null,
}));
vi.mock("@/lib/inbox/create-inbox-task", () => ({ createInboxTask: mocks.createTask }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));

import {
  applyGroupReplyPolicy,
  decideGroupReply,
  groupRowsNeedingReply,
  isOwnerInstruction,
  isSchedulingOrPriceQuestion,
} from "@/lib/group/group-reply-policy";

const base = {
  senderIsOwner: false,
  ownerInRoom: true,
  muted: false,
  unansweredCheck: false,
  ownerAnsweredSince: false,
  businessHours: true,
};

describe("decideGroupReply", () => {
  it("stays silent when the customer talks to the owner (no relay, no intro)", () => {
    expect(decideGroupReply({ ...base, text: "I will have to ride with you" })).toEqual({
      action: "silent",
      reason: "not_addressed",
    });
  });

  it("stays silent when the owner talks to the customer", () => {
    expect(decideGroupReply({ ...base, senderIsOwner: true, text: "Don't reply to this, I'll call you" }).action).toBe("silent");
  });

  it("'Village, let's move the appointment to 11:00 AM' from the owner is acted on here", () => {
    expect(decideGroupReply({ ...base, senderIsOwner: true, text: "Village, let's move the appointment to 11:00 AM" })).toEqual({
      action: "reply",
      reason: "addressed",
    });
  });

  it("'Can you write up an invoice for bryce?' (no name for Vinny) goes to the owner's own thread", () => {
    expect(
      decideGroupReply({ ...base, senderIsOwner: true, text: "Can you write up an invoice for bryce?", customerFirstName: "Bryce" }),
    ).toEqual({
      action: "route_to_owner_dm",
      reason: "owner_private_request",
    });
  });

  it("a customer's scheduling question waits 10 minutes for the owner during business hours", () => {
    expect(decideGroupReply({ ...base, text: "What time are you coming tomorrow?" }).action).toBe("wait_then_check");
    expect(decideGroupReply({ ...base, text: "What time are you coming tomorrow?", businessHours: false }).action).toBe("silent");
  });

  it("the 10-minute check answers only if the owner did not", () => {
    const check = { ...base, text: "What time tomorrow?", unansweredCheck: true };
    expect(decideGroupReply(check).action).toBe("reply");
    expect(decideGroupReply({ ...check, ownerAnsweredSince: true }).action).toBe("silent");
  });

  it("after 'village quiet' a customer question gets no reply", () => {
    expect(decideGroupReply({ ...base, text: "village quiet" }).action).toBe("mute");
    expect(decideGroupReply({ ...base, muted: true, text: "What time are you coming?" })).toEqual({ action: "silent", reason: "muted" });
    expect(decideGroupReply({ ...base, muted: true, text: "Village, come back" }).action).toBe("unmute");
  });

  it("only the owner can send Vinny out with 'stay out of this chat'", () => {
    expect(decideGroupReply({ ...base, senderIsOwner: true, text: "Please stay out of this chat" }).action).toBe("mute");
    expect(decideGroupReply({ ...base, text: "Please stay out of this chat" }).action).toBe("silent");
  });

  it("someone answering the question Vinny just asked is heard (owner or customer)", () => {
    expect(decideGroupReply({ ...base, senderIsOwner: true, text: "yes friday at 1 works", vinnyAskedLast: true })).toEqual({
      action: "reply",
      reason: "answering_vinny",
    });
    expect(decideGroupReply({ ...base, text: "Friday at 1 works", vinnyAskedLast: true }).action).toBe("reply");
  });

  it("a customer's yes to a pending reschedule reaches the agent", () => {
    expect(decideGroupReply({ ...base, text: "Yes", pendingReschedule: true })).toEqual({
      action: "reply",
      reason: "pending_reschedule",
    });
  });

  it("a mention of Village is not addressing it", () => {
    expect(
      decideGroupReply({ ...base, senderIsOwner: true, text: "You'll get the invoice from Village", customerFirstName: "Bryce" }).action,
    ).toBe("silent");
    expect(decideGroupReply({ ...base, text: "thanks, Village" }).action).toBe("reply");
  });

  it("the old quiet words still mute, and come back unmutes", () => {
    expect(decideGroupReply({ ...base, text: "village hush" }).action).toBe("mute");
    expect(decideGroupReply({ ...base, muted: true, text: "village come back" }).action).toBe("unmute");
  });

  it("the owner talking to the customer is not an instruction to Vinny", () => {
    const owner = { ...base, senderIsOwner: true, customerFirstName: "Bryce" };
    expect(decideGroupReply({ ...owner, text: "Can you send me the payment by Friday?" }).action).toBe("silent");
    expect(decideGroupReply({ ...owner, text: "Can you do the 3pm appointment?" }).action).toBe("silent");
    expect(decideGroupReply({ ...owner, text: "Village will text you the details" }).action).toBe("silent");
    expect(decideGroupReply({ ...owner, text: "hey village what time is Bryce booked?" }).action).toBe("reply");
  });

  it("the owner's own question (sent from the app) is not Vinny's", () => {
    // vinnyAskedLast is false for an owner-authored outbound; the customer's answer stays between them.
    expect(decideGroupReply({ ...base, text: "3pm works", vinnyAskedLast: false }).action).toBe("silent");
  });

  it("tells owner instructions apart from the owner talking to the customer", () => {
    expect(isOwnerInstruction("move the appointment to 11", "Bryce")).toBe(true);
    expect(isOwnerInstruction("can you send me photos of the gutters", "Bryce")).toBe(false);
    expect(isOwnerInstruction("let's do Thursday instead", "Bryce")).toBe(false);
    expect(isOwnerInstruction("send bryce the quote", "Bryce")).toBe(true);
  });

  it("without the owner in the room, Vinny is the business's voice as before", () => {
    expect(decideGroupReply({ ...base, ownerInRoom: false, text: "thanks!" }).action).toBe("reply");
  });

  it("recognizes scheduling and price questions, not small talk", () => {
    expect(isSchedulingOrPriceQuestion("How much for the gutters?")).toBe(true);
    expect(isSchedulingOrPriceQuestion("Can you come Thursday instead")).toBe(true);
    expect(isSchedulingOrPriceQuestion("Thanks so much!")).toBe(false);
  });
});

describe("applyGroupReplyPolicy", () => {
  const ctx = {
    conversationId: "conv-g",
    tenantId: "t1",
    mode: "customer_group",
    role: "homeowner",
    actorId: "cust-1",
    participants: [
      { actorId: "owner-1", role: "provider", name: "Parker" },
      { actorId: "cust-1", role: "homeowner", name: "Bryce" },
    ],
  } as never;
  const event = { messageSid: "sid-1", from: "+15555550101", to: "+15555550000" };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.muted.mockResolvedValue(false);
    mocks.reschedule.mockResolvedValue(null);
    mocks.messageFindMany.mockResolvedValue([]);
    mocks.messageFindFirst.mockResolvedValue(null);
    mocks.businessHours.mockResolvedValue(true);
    mocks.inngestSend.mockResolvedValue(undefined);
    mocks.createTask.mockResolvedValue({ ok: true });
  });

  it("schedules the 10-minute re-check of a customer question", async () => {
    const out = await applyGroupReplyPolicy({ ctx, event, text: "What time tomorrow?", inboundAt: new Date() });
    expect(out).toEqual({ proceed: false, reason: "waiting_for_owner" });
    const sent = mocks.inngestSend.mock.calls[0]![0];
    expect(sent).toMatchObject({
      id: "group-unanswered:sid-1",
      name: "comms/inbound.sms",
      data: { followUp: true, unansweredCheck: true, messageSid: "sid-1" },
    });
    expect(sent.ts).toBeGreaterThan(Date.now() + 9 * 60 * 1000);
  });

  it("stores the mute and acknowledges once", async () => {
    const out = await applyGroupReplyPolicy({ ctx, event, text: "village quiet", inboundAt: new Date() });
    expect(mocks.setMuted).toHaveBeenCalledWith("conv-g", true);
    expect(out).toMatchObject({ proceed: false, ack: expect.stringContaining("Village, come back") });
  });

  it("routes the owner's invoice ask to their own thread and posts nothing in the group", async () => {
    mocks.conversationFindFirst.mockResolvedValue({ id: "provider-thread" });
    const owner = { ...(ctx as object), role: "provider", actorId: "owner-1" } as never;
    const out = await applyGroupReplyPolicy({
      ctx: owner,
      event,
      text: "Can you write up an invoice for bryce?",
      inboundAt: new Date(),
    });
    expect(out).toEqual({ proceed: false, reason: "routed_to_owner_dm" });
    expect(mocks.conversationFindFirst.mock.calls[0]![0].where).toMatchObject({
      mode: "provider_dm",
      participants: { some: { actorId: "owner-1", removedAt: null } },
    });
    expect(mocks.inngestSend.mock.calls[0]![0]).toMatchObject({
      name: "comms/inbox.delegate",
      data: {
        providerThreadId: "provider-thread",
        referencedConversationId: "conv-g",
        customerActorId: "cust-1",
        typingInReferencedConversation: false,
        composedBody: expect.stringMatching(/^In my group with Bryce I asked/),
      },
    });
  });

  it("answers in the group when the owner's thread can't be found (never leaves the ask hanging)", async () => {
    mocks.conversationFindFirst.mockResolvedValue(null);
    const owner = { ...(ctx as object), role: "provider", actorId: "owner-1" } as never;
    expect(await applyGroupReplyPolicy({ ctx: owner, event, text: "Village invoice bryce $80", inboundAt: new Date() })).toEqual({
      proceed: true,
      reason: "route_failed",
    });
  });

  it("a customer question while muted goes to the owner's inbox as needing a reply", async () => {
    mocks.muted.mockResolvedValue(true);
    const out = await applyGroupReplyPolicy({ ctx, event, text: "What time are you coming?", inboundAt: new Date() });
    expect(out).toEqual({ proceed: false, reason: "muted" });
    expect(mocks.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "callback_requested", referencedConversationId: "conv-g", subjectActorId: "cust-1" }),
    );
  });

  it("the customer answering Vinny's own question is answered", async () => {
    mocks.messageFindMany.mockResolvedValue([
      { direction: "inbound", body: "Friday works", createdAt: new Date(), blooioMessageSid: "sid-1" },
      { direction: "outbound", body: "Does Friday at 1 work for you?", createdAt: new Date(Date.now() - 60_000), blooioMessageSid: "out-1" },
    ]);
    expect(await applyGroupReplyPolicy({ ctx, event, text: "Friday works", inboundAt: new Date() })).toEqual({
      proceed: true,
      reason: "answering_vinny",
    });
  });

  it("a question the owner sent from the Village app is theirs, not Vinny's", async () => {
    mocks.messageFindMany.mockResolvedValue([
      { direction: "inbound", body: "3pm works", createdAt: new Date(), blooioMessageSid: "sid-1", authorActorId: "cust-1" },
      { direction: "outbound", body: "What time works for you?", createdAt: new Date(Date.now() - 60_000), blooioMessageSid: "out-1", authorActorId: "owner-1" },
    ]);
    expect(await applyGroupReplyPolicy({ ctx, event, text: "3pm works", inboundAt: new Date() })).toEqual({
      proceed: false,
      reason: "not_addressed",
    });
  });

  it("re-queued folds the policy already cleared run as they are", async () => {
    expect(
      await applyGroupReplyPolicy({ ctx, event: { ...event, policyCleared: true }, text: "x", inboundAt: new Date() }),
    ).toEqual({ proceed: true, reason: "policy_cleared" });
  });

  it("folded messages keep only the ones Vinny should answer, judged by each author", async () => {
    const rows = [
      { id: "m1", blooioMessageSid: "s1", body: "I will have to ride with you", createdAt: new Date(), authorActorId: "cust-1" },
      { id: "m2", blooioMessageSid: "s2", body: "Village, what time tomorrow?", createdAt: new Date(), authorActorId: "cust-1" },
      { id: "m3", blooioMessageSid: "s3", body: "sounds good", createdAt: new Date(), authorActorId: "owner-1" },
    ];
    expect((await groupRowsNeedingReply(ctx, rows)).map((r) => r.id)).toEqual(["m2"]);
  });

  it("other modes are untouched", async () => {
    expect(await applyGroupReplyPolicy({ ctx: { ...(ctx as object), mode: "provider_dm" } as never, event, text: "hi", inboundAt: new Date() })).toEqual({
      proceed: true,
      reason: "not_a_group",
    });
  });
});
