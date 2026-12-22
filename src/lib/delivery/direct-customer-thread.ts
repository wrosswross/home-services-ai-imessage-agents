// The one-on-one thread a direct first reply (firstReplyMode=direct) goes out
// on, keyed so the customer's reply resolves into the same conversation.
//
// Why the thread's tenant is not always the provider: on the shared
// switchboard number the resolver derives tenant from the SENDER, and a
// homeowner always derives the house tenant (docs/switchboard.md). A 1:1
// thread stored under the provider's tenant would be retired on the first
// reply ("sender's account changed"). So on the shared number the thread is a
// house-tenant homeowner_dm linked to the provider via linkedProviderProfileId,
// exactly the shape the contact-token flow produces. The homeowner agent reads
// the link for its tools and the shared briefing. On a dedicated number the
// endpoint owns identity, so the thread belongs to the provider's tenant.
//
// When the canonical thread is already in use by another business (one 1:1
// thread per phone on the shared number) or the customer is not a plain
// homeowner, this returns null and the caller keeps today's group path.

import { Prisma, type ConversationMode } from "@prisma/client";

import { loadCollectedFacts, mergeCollectedFacts } from "@/lib/calendar/calendar-facts";
import { dmConversationSid } from "@/lib/channels/conversation-sid";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import {
  FIRST_REPLY_DIRECT_FACT,
  parseDirectThreadMarker,
  type DirectThreadMarker,
} from "@/lib/delivery/direct-thread-marker";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import {
  FIRST_SESSION_META_LEAD_FACT_KEY,
  readFirstSessionMetaLead,
} from "@/lib/first-session/state";

export type { DirectThreadMarker };

export type DirectThreadUnavailableReason =
  | "invalid_phone"
  | "no_sms_route"
  | "customer_not_homeowner"
  | "thread_linked_to_other_provider"
  | "thread_in_other_mode"
  | "thread_is_village_prospect";

export type EnsureDirectThreadResult =
  | { ok: true; conversationId: string; fromPhoneE164: string }
  | { ok: false; reason: DirectThreadUnavailableReason };

/** The direct-first-reply marker on a conversation, or null when it is not one. */
export async function loadDirectThreadMarker(
  conversationId: string,
): Promise<DirectThreadMarker | null> {
  const facts = await loadCollectedFacts(conversationId);
  return parseDirectThreadMarker(facts[FIRST_REPLY_DIRECT_FACT]);
}

/** Overwrite the marker (a new lead restarts it; a move records where it went). */
export async function writeDirectThreadMarker(
  conversationId: string,
  marker: DirectThreadMarker,
): Promise<void> {
  await mergeCollectedFacts(conversationId, { [FIRST_REPLY_DIRECT_FACT]: marker });
}

/** Shared number vs the tenant's own dedicated number, for thread ownership. */
async function senderIsDedicated(tenantId: string, fromPhoneE164: string): Promise<boolean> {
  const dedicated = await prisma.channelEndpoint.findFirst({
    where: { tenantId, channel: "sms", active: true, isShared: false, address: fromPhoneE164 },
    select: { id: true },
  });
  return dedicated !== null;
}

type ThreadRow = {
  id: string;
  tenantId: string;
  mode: ConversationMode;
  active: boolean;
  linkedProviderProfileId: string | null;
};

const THREAD_SELECT = {
  id: true,
  tenantId: true,
  mode: true,
  active: true,
  linkedProviderProfileId: true,
} as const;

async function createThread(opts: {
  threadTenantId: string;
  providerTenantId: string;
  blooioSid: string;
}): Promise<ThreadRow> {
  try {
    return await prisma.conversation.create({
      data: {
        tenantId: opts.threadTenantId,
        mode: "homeowner_dm",
        channels: ["sms"],
        primaryChannel: "sms",
        blooioSid: opts.blooioSid,
        linkedProviderProfileId: opts.providerTenantId,
        active: true,
      },
      select: THREAD_SELECT,
    });
  } catch (err) {
    // blooioSid is unique: an inbound reply (or a retry) created it first.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const row = await prisma.conversation.findUnique({
        where: { blooioSid: opts.blooioSid },
        select: THREAD_SELECT,
      });
      if (row) return row;
    }
    throw err;
  }
}

/**
 * Find or create the canonical 1:1 thread for a direct first reply and mark it.
 * Returns where to send, or why the direct path is not safe for this customer.
 */
async function isVillageAdLeadThread(conversationId: string): Promise<boolean> {
  const facts = await loadCollectedFacts(conversationId);
  return readFirstSessionMetaLead(facts[FIRST_SESSION_META_LEAD_FACT_KEY]) !== null;
}

export async function ensureDirectCustomerThread(opts: {
  tenantId: string;
  customerActorId: string;
  customerPhoneE164: string;
  leadId: string | null;
}): Promise<EnsureDirectThreadResult> {
  const phone = tryNormalizePhone(opts.customerPhoneE164);
  if (!phone) return { ok: false, reason: "invalid_phone" };

  const fromPhoneE164 = await getSmsSenderAddress(opts.tenantId);
  if (!fromPhoneE164) return { ok: false, reason: "no_sms_route" };

  // A provider, crew member, or parent texting back would be routed to their
  // own account by the resolver, away from this thread.
  const actor = await prisma.actor.findUnique({
    where: { id: opts.customerActorId },
    select: { kind: true },
  });
  if (actor?.kind !== "homeowner") return { ok: false, reason: "customer_not_homeowner" };

  const dedicated = await senderIsDedicated(opts.tenantId, fromPhoneE164);
  const threadTenantId = dedicated ? opts.tenantId : VILLAGE_HOUSE_TENANT_ID;
  const blooioSid = dmConversationSid(phone, fromPhoneE164);

  let thread: ThreadRow | null = await prisma.conversation.findUnique({
    where: { blooioSid },
    select: THREAD_SELECT,
  });

  if (thread) {
    if (thread.mode !== "homeowner_dm" || thread.tenantId !== threadTenantId) {
      return { ok: false, reason: "thread_in_other_mode" };
    }
    if (thread.linkedProviderProfileId && thread.linkedProviderProfileId !== opts.tenantId) {
      // Relinking would hand another business's live thread to this one.
      return { ok: false, reason: "thread_linked_to_other_provider" };
    }
    // Village's own ad leads talk to the prospect agent on this thread, even
    // when the founder works them from his Leads board. Linking it would
    // hand their replies to his business's agent.
    if (!thread.linkedProviderProfileId && (await isVillageAdLeadThread(thread.id))) {
      return { ok: false, reason: "thread_is_village_prospect" };
    }
    if (!thread.active || !thread.linkedProviderProfileId) {
      // The quote form is explicit attribution to this provider.
      await prisma.conversation.update({
        where: { id: thread.id },
        data: { active: true, linkedProviderProfileId: opts.tenantId },
      });
    }
  } else {
    thread = await createThread({ threadTenantId, providerTenantId: opts.tenantId, blooioSid });
  }

  const participant = await prisma.conversationParticipant.findFirst({
    where: { conversationId: thread.id, actorId: opts.customerActorId, removedAt: null },
    select: { id: true },
  });
  if (!participant) {
    await prisma.conversationParticipant.create({
      data: {
        conversationId: thread.id,
        actorId: opts.customerActorId,
        role: "homeowner",
        phoneE164: phone,
      },
    });
  }

  // Marked before the send so the customer's first reply already sees it.
  await writeDirectThreadMarker(thread.id, {
    tenantId: opts.tenantId,
    leadId: opts.leadId,
    customerActorId: opts.customerActorId,
    customerPhoneE164: phone,
    startedAt: new Date().toISOString(),
  });

  logger.info("direct_thread.ready", {
    tenantId: opts.tenantId,
    conversationId: thread.id,
    dedicated,
  });
  return { ok: true, conversationId: thread.id, fromPhoneE164 };
}

/** The customer's direct-first-reply thread with this provider, if there is one. */
export async function findDirectThreadForCustomer(opts: {
  tenantId: string;
  customerPhoneE164: string;
}): Promise<{ conversationId: string; marker: DirectThreadMarker } | null> {
  const phone = tryNormalizePhone(opts.customerPhoneE164);
  if (!phone) return null;
  const fromPhoneE164 = await getSmsSenderAddress(opts.tenantId);
  if (!fromPhoneE164) return null;
  const thread = await prisma.conversation.findUnique({
    where: { blooioSid: dmConversationSid(phone, fromPhoneE164) },
    select: { id: true, linkedProviderProfileId: true },
  });
  if (!thread || thread.linkedProviderProfileId !== opts.tenantId) return null;
  const marker = await loadDirectThreadMarker(thread.id);
  if (!marker || marker.tenantId !== opts.tenantId) return null;
  return { conversationId: thread.id, marker };
}
