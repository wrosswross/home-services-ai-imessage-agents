// In a group with the owner and a customer, Vinny is
// a good assistant in the room. It speaks when spoken to, when a
// customer's scheduling or price question has sat unanswered for 10 minutes
// in business hours, and when someone is answering the question Vinny
// itself just asked. Owner requests about money or drafts are answered in the
// owner's own thread, never in front of the customer. This runs before
// the model, so silence costs nothing and can't be talked out of.

import { randomUUID } from "node:crypto";

import { inngest } from "@/inngest/client";
import {
  isActiveLinkedReschedule,
  loadLinkedRescheduleRequest,
} from "@/lib/calendar/reschedule-request-context";
import { isWithinProactiveSendHours } from "@/lib/delivery/proactive-sms-budget";
import { detectGroupCommand } from "@/lib/group/classifier";
import { isGroupMuted, setGroupMuted } from "@/lib/group/group-mute";
import { buildInboxDelegateContext } from "@/lib/inbox/delegate-context";
import { createInboxTask } from "@/lib/inbox/create-inbox-task";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import type { Ctx } from "@/lib/resolver";

export const UNANSWERED_WAIT_MS = 10 * 60 * 1000;
/** How long a question Vinny asked keeps the next message "for Vinny". */
export const OPEN_QUESTION_MS = 6 * 60 * 60 * 1000;

/**
 * Vinny addressed by name: "Village, ...", "hey vinny", "thanks, Village".
 * A mention ("you'll get it from Village") is not addressing it.
 */
const ADDRESSED = new RegExp(
  [
    // "hey village", "ok vinny"
    String.raw`^\s*(?:hey|hi|hello|ok|okay|yo)[\s,]+(?:village|vinny)\b`,
    // "Village, ...", "Vinny: ...", "Village?"
    String.raw`^\s*(?:village|vinny)\s*[,:!?]`,
    // "Village can you ...", "Vinny what time ...", "Village invoice bryce $80"
    // (not "Village will text you")
    String.raw`^\s*(?:village|vinny)\s+(?:can|could|would|please|pls|let'?s|what|when|where|how|is|are|do|did|invoice|bill|draft|send|book|reschedule|schedule|cancel|remind|move|add|put|mark|record|make)\b`,
    // "thanks, Village", "@vinny"
    String.raw`[,;:]\s*(?:village|vinny)\b`,
    String.raw`@(?:village|vinny)\b`,
  ].join("|"),
  "i",
);
const OWNER_MUTE = /\bstay out of (?:this|the) (?:chat|thread|group|convo|conversation)\b/i;
const UNMUTE = /\b(?:village|vinny)[\s,]+come\s*back\b/i;
/**
 * An owner instruction meant for the assistant even without its name: a
 * request or command about a record ("Can you write up an invoice for
 * bryce?", "move the appointment to 11"). Talking to the customer ("can you
 * send me photos") has no record word and no third-person name.
 */
const TASK_VERB =
  String.raw`(?:invoice|bill|draft|write\s+up|send|text|book|reschedule|schedule|cancel|remind|add|put|mark|record|move|make)`;
/** "Can you send the invoice", "please move the appointment", "let's book her". */
const REQUEST_OPENER = new RegExp(
  String.raw`^\s*(?:(?:can|could|would|will)\s+you|please|pls|plz|go\s+ahead\s+and|let'?s)\s+${TASK_VERB}\b`,
  "i",
);
const TASK_VERB_START = new RegExp(String.raw`^\s*${TASK_VERB}\b`, "i");
/** "send me the payment", "text us": the owner asking the customer, not Vinny. */
const ASKS_THE_CUSTOMER = new RegExp(String.raw`\b${TASK_VERB}\s+(?:me|us)\b`, "i");
const TASK_NOUN = /\b(?:invoices?|quotes?|estimates?|receipts?|appointments?|bookings?|calendar|reminders?|payments?)\b/i;
/** Owner asks that belong in their own thread: money, documents, drafts. */
const OWNER_PRIVATE =
  /\b(?:invoice|invoices|bill|billing|receipt|paid|payment|pay me|charge|price|pricing|quote|estimate|expense|tip|draft)\b/i;
const QUESTION_START = /^(?:can|could|would|will|is|are|do|does|did|what|when|where|how|which|any)\b/i;
const SCHEDULING_OR_PRICE =
  /\b(?:when|what time|time|today|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekend|morning|afternoon|evening|reschedule|move|available|availability|open|arrive|eta|schedule|book|booking|slot|come|coming|how much|price|cost|quote|charge|rate|estimate)\b|\$\d/i;

export type GroupDecision =
  | { action: "reply"; reason: "addressed" | "owner_instruction" | "answering_vinny" | "pending_reschedule" | "unanswered_question" | "owner_absent" }
  | { action: "route_to_owner_dm"; reason: "owner_private_request" }
  | { action: "wait_then_check"; reason: "customer_question" }
  | { action: "mute" | "unmute"; reason: "command" }
  | { action: "silent"; reason: "muted" | "not_addressed" | "owner_answered" | "after_hours" };

export function isSchedulingOrPriceQuestion(text: string): boolean {
  const t = text.trim();
  return (t.includes("?") || QUESTION_START.test(t)) && SCHEDULING_OR_PRICE.test(t);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The owner talking about the customer in the third person ("for bryce", "bryce's"). */
function mentionsCustomer(text: string, customerFirstName: string | null): boolean {
  const name = customerFirstName?.trim();
  if (!name || name.length < 2) return false;
  const n = escapeRe(name);
  return new RegExp(
    `\\b(?:for|to|with|send|invoice|bill|remind|tell|charge|book)\\s+${n}\\b|\\b${n}['’]s\\b`,
    "i",
  ).test(text);
}

export function isOwnerInstruction(text: string, customerFirstName: string | null): boolean {
  const t = text.trim();
  if (!REQUEST_OPENER.test(t) && !TASK_VERB_START.test(t)) return false;
  if (ASKS_THE_CUSTOMER.test(t)) return false;
  return TASK_NOUN.test(t) || mentionsCustomer(t, customerFirstName);
}

export function isMuteCommand(text: string, senderIsOwner: boolean): boolean {
  return detectGroupCommand(text) === "quiet" || (senderIsOwner && OWNER_MUTE.test(text));
}

export function isUnmuteCommand(text: string): boolean {
  return detectGroupCommand(text) === "come_back" || UNMUTE.test(text);
}

export type GroupDecisionInput = {
  text: string;
  senderIsOwner: boolean;
  ownerInRoom: boolean;
  muted: boolean;
  /** This run is the 10-minute re-check of a customer question. */
  unansweredCheck: boolean;
  ownerAnsweredSince: boolean;
  businessHours: boolean;
  /** Vinny's message is the last one in the thread and it asked something. */
  vinnyAskedLast?: boolean;
  /** A reschedule request is waiting on the customer's yes or no. */
  pendingReschedule?: boolean;
  customerFirstName?: string | null;
};

/** Pure: what Vinny does with one group message. */
export function decideGroupReply(input: GroupDecisionInput): GroupDecision {
  const text = input.text.trim();
  if (isUnmuteCommand(text)) return { action: "unmute", reason: "command" };
  if (isMuteCommand(text, input.senderIsOwner)) return { action: "mute", reason: "command" };
  if (input.muted) return { action: "silent", reason: "muted" };

  if (input.unansweredCheck) {
    return input.ownerAnsweredSince
      ? { action: "silent", reason: "owner_answered" }
      : { action: "reply", reason: "unanswered_question" };
  }

  // Without the owner in the room, Vinny is the business's voice (old behavior).
  if (!input.ownerInRoom) return { action: "reply", reason: "owner_absent" };

  if (input.senderIsOwner) {
    const addressed = ADDRESSED.test(text);
    const instruction = isOwnerInstruction(text, input.customerFirstName ?? null);
    if (addressed || instruction) {
      if (OWNER_PRIVATE.test(text)) return { action: "route_to_owner_dm", reason: "owner_private_request" };
      return { action: "reply", reason: addressed ? "addressed" : "owner_instruction" };
    }
    if (input.vinnyAskedLast) return { action: "reply", reason: "answering_vinny" };
    return { action: "silent", reason: "not_addressed" };
  }

  if (ADDRESSED.test(text)) return { action: "reply", reason: "addressed" };
  if (input.pendingReschedule) return { action: "reply", reason: "pending_reschedule" };
  if (input.vinnyAskedLast) return { action: "reply", reason: "answering_vinny" };
  if (isSchedulingOrPriceQuestion(text)) {
    return input.businessHours
      ? { action: "wait_then_check", reason: "customer_question" }
      : { action: "silent", reason: "after_hours" };
  }
  return { action: "silent", reason: "not_addressed" };
}

export type GroupPrecheckEvent = {
  messageSid: string;
  from: string;
  to: string;
  body?: string;
  isGroup?: boolean;
  groupId?: string | null;
  participants?: unknown[];
  receivedAt?: string;
  unansweredCheck?: boolean;
  /** Re-queued folded messages the policy already let through. */
  policyCleared?: boolean;
};

export type GroupPrecheckResult =
  | { proceed: true; reason: string }
  | { proceed: false; reason: string; ack?: string };

const ownerActorIds = (ctx: Ctx) => ctx.participants.filter((p) => p.role === "provider").map((p) => p.actorId);

const customerFirstNameOf = (ctx: Ctx): string | null =>
  ctx.participants.find((p) => p.role === "homeowner")?.name?.trim().split(/\s+/)[0] ?? null;

/** Has the owner written in this group since `since`? */
async function ownerWroteSince(ctx: Ctx, since: Date): Promise<boolean> {
  const ids = ownerActorIds(ctx);
  if (ids.length === 0) return false;
  // Either way the owner reaches the group: texting it (inbound), or
  // writing from the Village app (outbound, with the owner as author).
  const row = await prisma.message.findFirst({
    where: {
      conversationId: ctx.conversationId,
      authorActorId: { in: ids },
      createdAt: { gt: since },
    },
    select: { id: true },
  });
  return row !== null;
}

/**
 * Vinny's own message is the latest one before this inbound and it asked
 * something, recently. The next message is most likely the answer.
 */
async function vinnyAskedLast(ctx: Ctx, inboundAt: Date, messageSid: string): Promise<boolean> {
  const rows = await prisma.message.findMany({
    where: { conversationId: ctx.conversationId, createdAt: { lte: new Date(inboundAt.getTime() + 1000) } },
    orderBy: { createdAt: "desc" },
    take: 3,
    select: { direction: true, body: true, createdAt: true, blooioMessageSid: true, authorActorId: true },
  });
  const previous = rows.find((row) => row.blooioMessageSid !== messageSid);
  if (!previous || previous.direction !== "outbound") return false;
  // The owner's own text from the Village app is outbound too; that question was theirs.
  if (previous.authorActorId && ownerActorIds(ctx).includes(previous.authorActorId)) return false;
  if (inboundAt.getTime() - previous.createdAt.getTime() > OPEN_QUESTION_MS) return false;
  return (previous.body ?? "").includes("?");
}

async function hasPendingReschedule(conversationId: string): Promise<boolean> {
  return isActiveLinkedReschedule(await loadLinkedRescheduleRequest(conversationId));
}

/** The owner's own 1:1 thread with Village (not just the tenant's latest). */
async function findOwnerThread(ctx: Ctx): Promise<{ id: string } | null> {
  return prisma.conversation.findFirst({
    where: {
      tenantId: ctx.tenantId,
      mode: "provider_dm",
      active: true,
      participants: { some: { actorId: ctx.actorId, removedAt: null } },
    },
    orderBy: { lastInboundAt: { sort: "desc", nulls: "last" } },
    select: { id: true },
  });
}

async function routeToOwnerDm(ctx: Ctx, text: string): Promise<boolean> {
  const providerThread = await findOwnerThread(ctx);
  if (!providerThread) return false;
  const customer = ctx.participants.find((p) => p.role === "homeowner");
  const inboxContext = await buildInboxDelegateContext({
    tenantId: ctx.tenantId,
    providerThreadId: providerThread.id,
    referencedConversationId: ctx.conversationId,
    ...(customer ? { customerActorId: customer.actorId } : {}),
  });
  await inngest.send({
    name: "comms/inbox.delegate",
    data: {
      delegateId: randomUUID(),
      tenantId: ctx.tenantId,
      providerActorId: ctx.actorId,
      providerThreadId: providerThread.id,
      referencedConversationId: ctx.conversationId,
      ...(customer ? { customerActorId: customer.actorId } : {}),
      // Stored as the owner's own message in their thread, so it reads as theirs.
      composedBody:
        `In my group with ${customer?.name ?? "my customer"} I asked: "${text.trim()}". ` +
        "Do it and answer me here. Don't post about it in the group.",
      inboxContext,
      // The group never sees typing for an ask answered in the owner's thread.
      typingInReferencedConversation: false,
    },
  });
  return true;
}

/** A customer question while Vinny is muted still reaches the owner. */
async function flagMutedQuestion(ctx: Ctx, text: string): Promise<void> {
  if (ctx.role !== "homeowner") return;
  if (!text.includes("?") && !isSchedulingOrPriceQuestion(text)) return;
  const customer = ctx.participants.find((p) => p.actorId === ctx.actorId);
  await createInboxTask({
    tenantId: ctx.tenantId,
    kind: "callback_requested",
    title: `${customer?.name ?? "Your customer"} is waiting on a reply`,
    preview: text.trim().slice(0, 200),
    referencedConversationId: ctx.conversationId,
    subjectActorId: ctx.actorId,
    metadata: { reason: "group_question_while_muted" },
  });
}

async function decisionInputs(
  ctx: Ctx,
  text: string,
  inboundAt: Date,
  messageSid: string,
  unansweredCheck: boolean,
): Promise<GroupDecisionInput> {
  const senderIsOwner = ctx.role === "provider";
  const [muted, askedLast, pendingReschedule, ownerAnsweredSince, businessHours] = await Promise.all([
    isGroupMuted(ctx.conversationId),
    vinnyAskedLast(ctx, inboundAt, messageSid),
    senderIsOwner ? Promise.resolve(false) : hasPendingReschedule(ctx.conversationId).catch(() => false),
    unansweredCheck ? ownerWroteSince(ctx, inboundAt) : Promise.resolve(false),
    isWithinProactiveSendHours(ctx.tenantId).catch(() => true),
  ]);
  return {
    text,
    senderIsOwner,
    ownerInRoom: ownerActorIds(ctx).length > 0,
    muted,
    unansweredCheck,
    ownerAnsweredSince,
    businessHours,
    vinnyAskedLast: askedLast,
    pendingReschedule,
    customerFirstName: customerFirstNameOf(ctx),
  };
}

/**
 * Apply the group policy for a customer_group turn. Returns proceed:false
 * when the agent should not run (and does any side effect: mute, the
 * 10-minute re-check, routing to the owner's thread).
 */
export async function applyGroupReplyPolicy(input: {
  ctx: Ctx;
  event: GroupPrecheckEvent;
  text: string;
  inboundAt: Date;
}): Promise<GroupPrecheckResult> {
  const { ctx, event, text } = input;
  if (ctx.mode !== "customer_group") return { proceed: true, reason: "not_a_group" };
  if (event.policyCleared === true) return { proceed: true, reason: "policy_cleared" };

  const decision = decideGroupReply(
    await decisionInputs(ctx, text, input.inboundAt, event.messageSid, event.unansweredCheck === true),
  );
  logger.info("group_policy.decision", {
    conversationId: ctx.conversationId,
    action: decision.action,
    reason: decision.reason,
  });

  switch (decision.action) {
    case "reply":
      return { proceed: true, reason: decision.reason };
    case "mute":
      await setGroupMuted(ctx.conversationId, true);
      return {
        proceed: false,
        reason: "muted_by_command",
        ack: "Got it, I'll stay quiet here. Say \"Village, come back\" anytime.",
      };
    case "unmute":
      await setGroupMuted(ctx.conversationId, false);
      return { proceed: false, reason: "unmuted_by_command", ack: "I'm back." };
    case "route_to_owner_dm": {
      const routed = await routeToOwnerDm(ctx, text).catch((err) => {
        logger.error("group_policy.route_failed", { conversationId: ctx.conversationId, err: String(err) });
        return false;
      });
      // If the owner's thread can't be reached, answering here beats silence.
      return routed ? { proceed: false, reason: "routed_to_owner_dm" } : { proceed: true, reason: "route_failed" };
    }
    case "wait_then_check":
      await inngest.send({
        id: `group-unanswered:${event.messageSid}`,
        name: "comms/inbound.sms",
        ts: Date.now() + UNANSWERED_WAIT_MS,
        data: {
          messageSid: event.messageSid,
          from: event.from,
          to: event.to,
          body: text,
          attachmentUrls: [],
          isGroup: event.isGroup ?? true,
          groupId: event.groupId ?? null,
          participants: event.participants ?? [],
          receivedAt: input.inboundAt.toISOString(),
          followUp: true,
          unansweredCheck: true,
        },
      });
      return { proceed: false, reason: "waiting_for_owner" };
    default:
      if (decision.reason === "muted") {
        await flagMutedQuestion(ctx, text).catch((err) =>
          logger.warn("group_policy.muted_flag_failed", { conversationId: ctx.conversationId, err: String(err) }),
        );
      }
      return { proceed: false, reason: decision.reason };
  }
}

/**
 * Folded messages (several arrived while a turn ran) get the same policy:
 * only the ones Vinny should answer go to the model. Each message's own run
 * already did its side effects (mute, the 10-minute re-check, routing).
 */
export async function groupRowsNeedingReply<T extends { body: string; authorActorId?: string | null; createdAt: Date; blooioMessageSid: string | null; id: string }>(
  ctx: Ctx,
  rows: T[],
): Promise<T[]> {
  if (ctx.mode !== "customer_group" || rows.length === 0) return rows;
  const owners = new Set(ownerActorIds(ctx));
  const kept: T[] = [];
  for (const row of rows) {
    const senderIsOwner = row.authorActorId ? owners.has(row.authorActorId) : false;
    const base = await decisionInputs(
      { ...ctx, role: senderIsOwner ? "provider" : "homeowner" } as Ctx,
      row.body,
      row.createdAt,
      row.blooioMessageSid ?? row.id,
      false,
    );
    const decision = decideGroupReply(base);
    if (decision.action === "reply") kept.push(row);
  }
  return kept;
}
