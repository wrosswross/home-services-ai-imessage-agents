// Who the customer is in a customer_group, read from the room itself.
//
// In a group the customer is not a guess: they are sitting in the thread. One loop emailed Remy's invite to blake.rivers45@example.com because the tool
// resolved the attendee through a CRM name lookup instead of the participant
// list. In a group, the room is the source of truth.

import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { resolveTenantCustomerName } from "@/lib/identity/customer-name";

export type GroupCustomerContact = {
  actorId: string;
  participantId: string;
  displayName: string | null;
  email: string | null;
  phoneE164: string | null;
};

/**
 * Homeowner participants in a group, contacts with an email first so callers
 * that need somewhere to send an .ics can take the head of the list.
 */
export async function loadGroupCustomerContacts(
  conversationId: string,
): Promise<GroupCustomerContact[]> {
  const participants = await prisma.conversationParticipant.findMany({
    where: { conversationId, role: "homeowner", removedAt: null },
    orderBy: { addedAt: "asc" },
    select: {
      id: true,
      actorId: true,
      phoneE164: true,
      email: true,
      actor: {
        select: {
          firstName: true,
          lastName: true,
          phoneE164: true,
          email: true,
        },
      },
    },
  });

  const contacts = participants.map((participant) => {
    const name = [participant.actor.firstName, participant.actor.lastName]
      .filter(Boolean)
      .join(" ")
      .trim();
    return {
      actorId: participant.actorId,
      participantId: participant.id,
      displayName: name || null,
      email: participant.email?.trim() || participant.actor.email?.trim() || null,
      phoneE164: participant.phoneE164?.trim() || participant.actor.phoneE164?.trim() || null,
    };
  });

  return [
    ...contacts.filter((contact) => contact.email),
    ...contacts.filter((contact) => !contact.email),
  ];
}

/**
 * Keep only emails that belong to someone in this group. An email the model
 * carried over from another thread is not an attendee here.
 */
export function restrictEmailsToGroup(
  explicit: readonly string[],
  contacts: readonly GroupCustomerContact[],
): { allowed: string[]; rejected: string[] } {
  const known = new Set(
    contacts
      .map((contact) => contact.email?.toLowerCase())
      .filter((email): email is string => Boolean(email)),
  );

  const allowed: string[] = [];
  const rejected: string[] = [];
  for (const email of explicit) {
    const normalized = email.trim().toLowerCase();
    if (!normalized) continue;
    if (known.has(normalized)) allowed.push(email.trim());
    else rejected.push(email.trim());
  }
  return { allowed, rejected };
}

/** Two tokens of letters, hyphens, or apostrophes. Enough to be a person's name. */
const NAME_SHAPE = /^[\p{L}][\p{L}'-]*(?:\s+[\p{L}][\p{L}'-]*)?$/u;

export function looksLikePersonName(candidate: string | null | undefined): boolean {
  const trimmed = candidate?.trim();
  if (!trimmed || trimmed.length > 60) return false;
  if (/^customer$/i.test(trimmed)) return false;
  return NAME_SHAPE.test(trimmed);
}

/**
 * Fill in a nameless group customer from a name the provider used in-thread, so
 * "Remy" resolves next time. Only fills blanks: never renames a known actor,
 * and never guesses when the group holds more than one customer.
 */
export async function ensureGroupCustomerName(opts: {
  tenantId: string;
  conversationId: string;
  candidateName: string | null | undefined;
  contacts?: readonly GroupCustomerContact[];
}): Promise<string | null> {
  const candidate = opts.candidateName?.trim();
  if (!looksLikePersonName(candidate)) return null;

  const contacts = opts.contacts ?? (await loadGroupCustomerContacts(opts.conversationId));
  if (contacts.length !== 1) return null;

  const contact = contacts[0]!;
  if (contact.displayName) return contact.displayName;

  // A CRM record may already name them even when the actor row does not.
  const known = await resolveTenantCustomerName({
    tenantId: opts.tenantId,
    actorId: contact.actorId,
  });
  if (known) return known;

  const [firstName, ...rest] = candidate!.split(/\s+/);
  const lastName = rest.join(" ").trim() || null;

  try {
    await prisma.actor.update({
      where: { id: contact.actorId },
      data: { firstName: firstName ?? null, lastName },
    });
  } catch (err) {
    logger.warn("group_customer_contact.name_capture_failed", {
      err: String(err),
      actorId: contact.actorId,
    });
    return null;
  }

  logger.info("group_customer_contact.name_captured", {
    conversationId: opts.conversationId,
    actorId: contact.actorId,
  });
  return candidate!;
}
