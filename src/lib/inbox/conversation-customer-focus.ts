import { mergeCollectedFacts } from "@/lib/calendar/calendar-facts";
import { formatActorDisplayName } from "@/lib/inbox/actor-display";
import { toInboxChannel } from "@/lib/inbox/format-thread-preview";
import * as providerData from "@/lib/provider/provider-data";
import { prisma } from "@/lib/prisma";

export const FOCUS_ACTOR_ID_KEY = "conversation_focus_customer_actor_id";
export const FOCUS_NAME_KEY = "conversation_focus_customer_name";

export type ConversationCustomerFocus = {
  customerActorId: string;
  contactDisplayName: string;
  email: string | null;
  phoneE164: string | null;
  preferredChannel: "sms" | "email" | null;
};

const BARE_PRONOUNS = new Set([
  "her",
  "him",
  "them",
  "they",
  "she",
  "he",
  "that her",
  "that him",
  "ella",
  "él",
  "el",
  "ellos",
  "ellas",
  "їй",
  "йому",
  "їм",
  "її",
  "його",
  "вона",
  "він",
  "вони",
]);

/** Phrases that refer to the Needs You notify thread, not arbitrary pronouns. */
const NOTIFY_THREAD_PHRASES = [
  "that customer",
  "the customer",
  "this customer",
  "that one",
  "this one",
  "the one above",
  "one above",
  "above",
  "ese cliente",
  "esa cliente",
  "el cliente",
  "la cliente",
  "este cliente",
  "цей клієнт",
  "той клієнт",
  "клієнт",
];

const CHANNEL_BACK_PHRASES = [
  "email them back",
  "text them back",
  "tell them back",
  "mándale un correo",
  "mandale un correo",
  "escríbele",
  "escribele",
  "envíale",
  "enviale",
  "напиши їм",
  "напиши им",
  "надішли їм",
];

const COMMON_WORDS = new Set([
  "check",
  "inbox",
  "needs",
  "you",
  "village",
  "quote",
  "send",
  "follow",
  "saturday",
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "pressure",
  "wash",
  "just",
  "the",
  "for",
  "from",
  "last",
  "week",
]);

function normalize(input: string): string {
  return input.trim().toLowerCase();
}

export function isBarePronoun(identifier: string): boolean {
  const id = normalize(identifier);
  if (!id) return true;
  if (BARE_PRONOUNS.has(id)) return true;
  const lastWord = id.split(/\s+/).pop() ?? "";
  return BARE_PRONOUNS.has(lastWord);
}

export function isNotifyThreadReference(identifier: string): boolean {
  const id = normalize(identifier);
  if (NOTIFY_THREAD_PHRASES.some((phrase) => id === phrase || id.includes(phrase))) {
    return true;
  }
  return CHANNEL_BACK_PHRASES.some((phrase) => id.includes(phrase));
}

export function isDeicticOnly(identifier: string): boolean {
  return isBarePronoun(identifier) || isNotifyThreadReference(identifier);
}

export async function loadConversationCustomerFocus(
  providerConversationId: string,
  tenantId: string,
): Promise<ConversationCustomerFocus | null> {
  const row = await prisma.conversationContext.findUnique({
    where: { conversationId: providerConversationId },
    select: { collectedFacts: true },
  });
  const facts = (row?.collectedFacts ?? {}) as Record<string, unknown>;
  const actorId =
    typeof facts[FOCUS_ACTOR_ID_KEY] === "string" ? facts[FOCUS_ACTOR_ID_KEY] : null;
  if (!actorId) return null;

  const actor = await prisma.actor.findFirst({
    where: { id: actorId, kind: "homeowner" },
    select: {
      id: true,
      kind: true,
      firstName: true,
      lastName: true,
      email: true,
      phoneE164: true,
    },
  });
  if (!actor) return null;

  const emailThread = actor.email
    ? await prisma.conversation.findFirst({
        where: {
          tenantId,
          mode: "homeowner_dm",
          channels: { has: "email" },
          participants: { some: { actorId: actor.id, removedAt: null } },
        },
        select: { primaryChannel: true },
        orderBy: { lastInboundAt: "desc" },
      })
    : null;

  const smsThread = await prisma.conversation.findFirst({
    where: {
      tenantId,
      mode: "homeowner_dm",
      channels: { has: "sms" },
      participants: { some: { actorId: actor.id, removedAt: null } },
    },
    select: { primaryChannel: true },
    orderBy: { lastInboundAt: "desc" },
  });

  const preferredChannel = emailThread
    ? toInboxChannel(emailThread.primaryChannel)
    : smsThread
      ? toInboxChannel(smsThread.primaryChannel)
      : null;

  return {
    customerActorId: actor.id,
    contactDisplayName: formatActorDisplayName(actor).displayName,
    email: actor.email,
    phoneE164: actor.phoneE164,
    preferredChannel,
  };
}

export async function setConversationCustomerFocus(
  providerConversationId: string,
  customerActorId: string,
  contactDisplayName: string,
): Promise<void> {
  await mergeCollectedFacts(providerConversationId, {
    [FOCUS_ACTOR_ID_KEY]: customerActorId,
    [FOCUS_NAME_KEY]: contactDisplayName,
  });
}

async function resolveActorIdForCustomerRecord(
  tenantId: string,
  customer: providerData.CustomerRecord,
): Promise<string | null> {
  if (customer.userId) {
    const linked = await prisma.actor.findFirst({
      where: { linkedUserId: customer.userId },
      select: { id: true },
    });
    if (linked) return linked.id;
  }

  if (customer.email) {
    const byEmail = await prisma.actor.findFirst({
      where: { email: customer.email, kind: "homeowner" },
      select: { id: true },
    });
    if (byEmail) {
      const inTenant = await prisma.conversationParticipant.findFirst({
        where: {
          actorId: byEmail.id,
          removedAt: null,
          conversation: { tenantId },
        },
        select: { id: true },
      });
      if (inTenant) return byEmail.id;
    }
  }

  if (customer.phone) {
    const byPhone = await prisma.actor.findFirst({
      where: { phoneE164: customer.phone, kind: "homeowner" },
      select: { id: true },
    });
    if (byPhone) {
      const inTenant = await prisma.conversationParticipant.findFirst({
        where: {
          actorId: byPhone.id,
          removedAt: null,
          conversation: { tenantId },
        },
        select: { id: true },
      });
      if (inTenant) return byPhone.id;
    }
  }

  return null;
}

function extractNameCandidates(message: string): string[] {
  const candidates: string[] = [];
  const twoWord = message.matchAll(/\b([A-Za-z]{2,})\s+([A-Za-z]{2,})\b/g);
  for (const match of twoWord) {
    const first = match[1]!;
    const second = match[2]!;
    if (COMMON_WORDS.has(first.toLowerCase()) || COMMON_WORDS.has(second.toLowerCase())) {
      continue;
    }
    candidates.push(`${first} ${second}`);
  }
  return candidates;
}

export { extractNameCandidates };

/** Scan a provider message for explicitly named customers and move focus to the last match. */
export async function refreshConversationFocusFromMessage(
  providerConversationId: string,
  tenantId: string,
  message: string,
): Promise<ConversationCustomerFocus | null> {
  const candidates = extractNameCandidates(message);
  if (candidates.length === 0) return null;

  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const name = candidates[i]!;
    const results = await providerData.lookupCustomer(tenantId, { name });
    if (results.length !== 1) continue;

    const customer = results[0]!;
    const actorId = await resolveActorIdForCustomerRecord(tenantId, customer);
    if (!actorId) continue;

    const displayName =
      [customer.firstName, customer.lastName].filter(Boolean).join(" ") || name;
    await setConversationCustomerFocus(providerConversationId, actorId, displayName);
    return loadConversationCustomerFocus(providerConversationId, tenantId);
  }

  return null;
}

export async function updateFocusFromLookupCustomer(
  providerConversationId: string,
  tenantId: string,
  customer: providerData.CustomerRecord,
): Promise<void> {
  const actorId = await resolveActorIdForCustomerRecord(tenantId, customer);
  if (!actorId) return;
  const displayName =
    [customer.firstName, customer.lastName].filter(Boolean).join(" ") || "Customer";
  await setConversationCustomerFocus(providerConversationId, actorId, displayName);
}

export async function updateFocusFromActiveCustomer(
  providerConversationId: string,
  customerActorId: string,
  contactDisplayName: string,
): Promise<void> {
  await setConversationCustomerFocus(
    providerConversationId,
    customerActorId,
    contactDisplayName,
  );
}
