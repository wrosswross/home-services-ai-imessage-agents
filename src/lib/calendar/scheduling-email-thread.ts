// Binds calendar invite state to the AgentMail thread customers reply-all on.

import {
  calendarFactsToRecord,
  mergeCollectedFacts,
  type CalendarInviteFacts,
} from "@/lib/calendar/calendar-facts";
import { findActorByEmail } from "@/lib/identity/find-actor-by-email";
import { normalizeEmail } from "@/lib/identity/normalize";
import { prisma } from "@/lib/prisma";

/**
 * After a calendar email is sent, attach invite facts to that email thread's
 * conversation. Mail sent through Resend has no AgentMail thread yet
 * (agentmailThreadId null): the conversation is created bare, and the reply
 * route points the customer's reply at it.
 */
export async function linkCalendarInviteToEmailThread(opts: {
  tenantId: string;
  agentmailThreadId: string | null;
  customerEmail: string;
  facts: CalendarInviteFacts;
  providerConversationId?: string;
}): Promise<string> {
  const factsRecord = {
    ...calendarFactsToRecord(opts.facts),
    scheduling_email_thread: true,
  };

  const existing = opts.agentmailThreadId
    ? await prisma.conversation.findUnique({
        where: { agentmailThreadId: opts.agentmailThreadId },
        select: { id: true },
      })
    : null;

  let emailConversationId: string;

  if (existing) {
    emailConversationId = existing.id;
    await mergeCollectedFacts(emailConversationId, factsRecord);
  } else {
    const created = await prisma.conversation.create({
      data: {
        tenantId: opts.tenantId,
        mode: "homeowner_dm",
        channels: ["email"],
        primaryChannel: "email",
        agentmailThreadId: opts.agentmailThreadId,
        active: true,
      },
      select: { id: true },
    });
    emailConversationId = created.id;

    let customerEmail: string;
    try {
      customerEmail = normalizeEmail(opts.customerEmail);
    } catch {
      customerEmail = opts.customerEmail.trim().toLowerCase();
    }

    const customerActor = await findActorByEmail(customerEmail);

    if (customerActor) {
      await prisma.conversationParticipant.create({
        data: {
          conversationId: emailConversationId,
          actorId: customerActor.id,
          role: "homeowner",
          email: customerEmail,
        },
      });
    }

    await mergeCollectedFacts(emailConversationId, factsRecord);
  }

  if (opts.providerConversationId) {
    await mergeCollectedFacts(opts.providerConversationId, {
      ...(opts.agentmailThreadId
        ? { calendar_email_thread_id: opts.agentmailThreadId }
        : {}),
      calendar_email_conversation_id: emailConversationId,
    });
  }

  return emailConversationId;
}

/** Load calendar facts from this conversation or the linked invite email thread. */
export async function loadCalendarFactsForConversation(
  conversationId: string,
): Promise<{
  facts: Record<string, unknown>;
  calendar: ReturnType<
    typeof import("@/lib/calendar/calendar-facts").parseCalendarFacts
  >;
}> {
  const { loadCollectedFacts, parseCalendarFacts } = await import(
    "@/lib/calendar/calendar-facts"
  );

  const local = await loadCollectedFacts(conversationId);
  let calendar = parseCalendarFacts(local);
  if (calendar) {
    return { facts: local, calendar };
  }

  const threadId = local.calendar_email_thread_id;
  if (typeof threadId === "string" && threadId) {
    const linked = await prisma.conversation.findUnique({
      where: { agentmailThreadId: threadId },
      select: { id: true },
    });
    if (linked) {
      const linkedFacts = await loadCollectedFacts(linked.id);
      calendar = parseCalendarFacts(linkedFacts);
      if (calendar) {
        return { facts: linkedFacts, calendar };
      }
    }
  }

  const emailConvId = local.calendar_email_conversation_id;
  if (typeof emailConvId === "string" && emailConvId) {
    const linkedFacts = await loadCollectedFacts(emailConvId);
    calendar = parseCalendarFacts(linkedFacts);
    if (calendar) {
      return { facts: linkedFacts, calendar };
    }
  }

  return { facts: local, calendar: null };
}

/** Conversation id whose collectedFacts should be updated after a reschedule. */
export async function primaryCalendarFactsConversationId(
  conversationId: string,
): Promise<string> {
  const { loadCollectedFacts, parseCalendarFacts } = await import(
    "@/lib/calendar/calendar-facts"
  );
  const local = await loadCollectedFacts(conversationId);
  if (parseCalendarFacts(local)) return conversationId;

  const threadId = local.calendar_email_thread_id;
  if (typeof threadId === "string" && threadId) {
    const linked = await prisma.conversation.findUnique({
      where: { agentmailThreadId: threadId },
      select: { id: true },
    });
    if (linked) return linked.id;
  }

  const emailConvId = local.calendar_email_conversation_id;
  if (typeof emailConvId === "string" && emailConvId) {
    return emailConvId;
  }

  return conversationId;
}
