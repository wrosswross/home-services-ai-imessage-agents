import type { ConversationCustomerFocus } from "@/lib/inbox/conversation-customer-focus";
import {
  isBarePronoun,
  isDeicticOnly,
  isNotifyThreadReference,
} from "@/lib/inbox/conversation-customer-focus";
import type { ProviderActiveCustomerContext } from "@/lib/inbox/provider-active-customer-context";
import { listUnreadCustomerThreads } from "@/lib/inbox/briefing";
import { prisma } from "@/lib/prisma";
import type { CustomerRecord } from "@/lib/provider/provider-data";
import { localizeProviderCopy } from "@/lib/locale/localize-provider-copy";
import type { SupportedLanguage } from "@/lib/locale/types";
import * as providerData from "@/lib/provider/provider-data";

const CONVERSATION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STREET = /\b(\d{1,6}\s+[a-z][a-z0-9 .'-]{2,40})\b/i;

export function extractStreetMention(text: string): string | null {
  const match = text.match(STREET);
  return match?.[1]?.trim() ?? null;
}

function normalize(input: string): string {
  return input.trim().toLowerCase();
}

function firstNameOf(name: string): string {
  return name.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
}

function matchesActiveCustomerName(
  customerIdentifier: string,
  active: ProviderActiveCustomerContext,
): boolean {
  const id = normalize(customerIdentifier);
  const activeFull = normalize(active.contactDisplayName);
  const activeFirst = firstNameOf(active.contactDisplayName);

  if (activeFull && id === activeFull) return true;
  if (activeFirst && id === activeFirst) return true;
  return false;
}

export type RelayCustomerResolution =
  | { kind: "active"; active: ProviderActiveCustomerContext }
  | { kind: "focus"; focus: ConversationCustomerFocus }
  | { kind: "lookup"; customer: CustomerRecord; referencedConversationId?: string | null }
  | { kind: "lookup_ambiguous"; customers: CustomerRecord[] }
  | { kind: "not_found"; identifier: string }
  | { kind: "needs_clarification"; message: string; candidates: string[] };

type ResolveRelayCustomerInput = {
  tenantId: string;
  customerIdentifier: string;
  active: ProviderActiveCustomerContext | null;
  focus: ConversationCustomerFocus | null;
  providerLanguage?: SupportedLanguage;
};

export async function resolveRelayCustomer(
  input: ResolveRelayCustomerInput,
): Promise<RelayCustomerResolution> {
  const { tenantId, customerIdentifier, active, focus, providerLanguage = "en" } = input;
  const id = normalize(customerIdentifier);

  if (!id) {
    return buildClarification(active, focus, providerLanguage);
  }

  if (CONVERSATION_ID.test(customerIdentifier.trim())) {
    const fromThread = await resolveByConversationId(tenantId, customerIdentifier.trim());
    if (fromThread) return fromThread;
  }

  const unreadMatch = await resolveFromUnreadThreads(tenantId, customerIdentifier);
  if (unreadMatch) return unreadMatch;

  const street = extractStreetMention(customerIdentifier);
  if (street) {
    const byAddress = await providerData.lookupCustomerFromCrm(tenantId, { address: street });
    if (byAddress.length === 1) {
      return { kind: "lookup", customer: byAddress[0]! };
    }
    if (byAddress.length > 1) {
      return { kind: "lookup_ambiguous", customers: byAddress };
    }
  }

  if (isDeicticOnly(customerIdentifier)) {
    if (isBarePronoun(customerIdentifier)) {
      if (focus) return { kind: "focus", focus };
      if (active) {
        return buildClarification(active, focus, providerLanguage);
      }
      return {
        kind: "needs_clarification",
        message: localizeProviderCopy("relay_which_customer", providerLanguage),
        candidates: [],
      };
    }

    if (isNotifyThreadReference(customerIdentifier)) {
      if (focus) return { kind: "focus", focus };
      if (active) return { kind: "active", active };
      return {
        kind: "needs_clarification",
        message: localizeProviderCopy("relay_which_thread", providerLanguage),
        candidates: [],
      };
    }
  }

  if (active && matchesActiveCustomerName(customerIdentifier, active)) {
    return { kind: "active", active };
  }

  if (focus && normalize(focus.contactDisplayName) === id) {
    return { kind: "focus", focus };
  }
  if (focus && firstNameOf(focus.contactDisplayName) === id) {
    return { kind: "focus", focus };
  }

  const fromGroup = await resolveFromActiveCustomerGroups(tenantId, customerIdentifier);
  if (fromGroup) return fromGroup;

  const isPhone = /^\+?\d[\d\s()-]{6,}$/.test(customerIdentifier.trim());
  const isEmail = customerIdentifier.includes("@");

  const results = await providerData.lookupCustomer(tenantId, {
    phone: isPhone ? customerIdentifier.replace(/\s/g, "") : undefined,
    email: isEmail ? customerIdentifier : undefined,
    name: !isPhone && !isEmail ? customerIdentifier : undefined,
  });

  if (results.length === 0) {
    if (active) {
      return {
        kind: "not_found",
        identifier: customerIdentifier,
      };
    }
    return { kind: "not_found", identifier: customerIdentifier };
  }

  if (results.length > 1) {
    return { kind: "lookup_ambiguous", customers: results };
  }

  return { kind: "lookup", customer: results[0]! };
}

async function resolveFromActiveCustomerGroups(
  tenantId: string,
  customerIdentifier: string,
): Promise<RelayCustomerResolution | null> {
  const id = normalize(customerIdentifier);
  if (!id) return null;
  if (customerIdentifier.includes("@")) return null;
  if (/^\+?\d[\d\s()-]{6,}$/.test(customerIdentifier.trim())) return null;

  const groups = await prisma.conversation.findMany({
    where: {
      tenantId,
      mode: "customer_group",
      active: true,
    },
    orderBy: { lastInboundAt: "desc" },
    take: 50,
    select: {
      id: true,
      participants: {
        where: { role: "homeowner", removedAt: null },
        take: 1,
        select: {
          actorId: true,
          phoneE164: true,
          email: true,
          actor: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              phoneE164: true,
              email: true,
            },
          },
        },
      },
    },
  });

  const hits: Array<{ conversationId: string; customer: CustomerRecord }> = [];
  for (const group of groups) {
    const participant = group.participants[0];
    const actor = participant?.actor;
    if (!participant || !actor) continue;
    const first = (actor.firstName ?? "").trim().toLowerCase();
    const last = (actor.lastName ?? "").trim().toLowerCase();
    const full = [first, last].filter(Boolean).join(" ");
    if (id !== first && id !== full) continue;
    hits.push({
      conversationId: group.id,
      customer: customerRecordFromGroupParticipant(participant),
    });
  }

  if (hits.length === 0) return null;
  if (hits.length === 1) {
    return {
      kind: "lookup",
      customer: hits[0]!.customer,
      referencedConversationId: hits[0]!.conversationId,
    };
  }

  const uniqueActors = new Set(hits.map((hit) => hit.customer.actorId ?? hit.conversationId));
  if (uniqueActors.size === 1) {
    return {
      kind: "lookup",
      customer: hits[0]!.customer,
      referencedConversationId: hits[0]!.conversationId,
    };
  }
  return { kind: "lookup_ambiguous", customers: hits.map((hit) => hit.customer) };
}

function customerRecordFromGroupParticipant(participant: {
  actorId: string;
  phoneE164: string | null;
  email: string | null;
  actor: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    phoneE164: string | null;
    email: string | null;
  };
}): CustomerRecord {
  return {
    customerProfileId: null,
    crmCustomerId: null,
    actorId: participant.actor.id,
    userId: null,
    firstName: participant.actor.firstName,
    lastName: participant.actor.lastName,
    phone: participant.phoneE164 ?? participant.actor.phoneE164,
    email: participant.actor.email ?? participant.email,
    addressLine1: null,
    city: null,
    state: null,
    zip: null,
    bookingsWithThisProvider: 0,
    lastBookingAt: null,
    lastInvoiceStatus: null,
    clientNote: null,
    source: "actor",
  };
}

async function resolveByConversationId(
  tenantId: string,
  conversationId: string,
): Promise<RelayCustomerResolution | null> {
  const conversation = await prisma.conversation.findFirst({
    where: {
      id: conversationId,
      tenantId,
      mode: { in: ["homeowner_dm", "customer_group"] },
      active: true,
    },
    select: {
      id: true,
      participants: {
        where: { role: "homeowner", removedAt: null },
        select: {
          actor: { select: { firstName: true, lastName: true, phoneE164: true, email: true } },
        },
        take: 1,
      },
    },
  });
  if (!conversation) return null;
  const actor = conversation.participants[0]?.actor;
  const name = [actor?.firstName, actor?.lastName].filter(Boolean).join(" ").trim();
  const results = await providerData.lookupCustomer(tenantId, {
    phone: actor?.phoneE164 ?? undefined,
    email: actor?.email ?? undefined,
    name: name || undefined,
  });
  if (results.length === 1) {
    return { kind: "lookup", customer: results[0]!, referencedConversationId: conversation.id };
  }
  if (results.length > 1) {
    return { kind: "lookup_ambiguous", customers: results };
  }
  return null;
}

async function resolveFromUnreadThreads(
  tenantId: string,
  customerIdentifier: string,
): Promise<RelayCustomerResolution | null> {
  const needle = normalize(customerIdentifier);
  const wantsThread = /\bunread\b/.test(needle) || /\bthread\b/.test(needle);
  const street = extractStreetMention(customerIdentifier);
  if (!wantsThread && !street && !CONVERSATION_ID.test(customerIdentifier.trim())) {
    return null;
  }

  // Any age: the owner may name an older thread Vinny no longer lists.
  const threads = await listUnreadCustomerThreads(tenantId, 20, new Date(), { anyAge: true });
  const hits = threads.filter((thread) => {
    if (thread.conversationId === customerIdentifier.trim()) return true;
    const hay = `${thread.contactName} ${thread.preview} ${thread.addressSnippet ?? ""}`.toLowerCase();
    if (street && hay.includes(street.toLowerCase())) return true;
    if (!wantsThread) return false;
    const keywords = needle
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 3 && !["unread", "thread", "that", "this"].includes(word));
    return keywords.some((word) => hay.includes(word));
  });

  if (hits.length !== 1) return null;
  const hit = hits[0]!;
  const results = await providerData.lookupCustomer(tenantId, { name: hit.contactName });
  if (results.length === 1) {
    return { kind: "lookup", customer: results[0]!, referencedConversationId: hit.conversationId };
  }
  if (results.length > 1) {
    return { kind: "lookup_ambiguous", customers: results };
  }
  return null;
}

function buildClarification(
  active: ProviderActiveCustomerContext | null,
  focus: ConversationCustomerFocus | null,
  providerLanguage: SupportedLanguage,
): RelayCustomerResolution {
  const candidates = [
    focus?.contactDisplayName,
    active?.contactDisplayName,
  ].filter((name): name is string => Boolean(name));

  const unique = [...new Set(candidates)];

  if (unique.length === 1) {
    return {
      kind: "needs_clarification",
      message: localizeProviderCopy("relay_confirm_one_customer", providerLanguage, {
        name: unique[0]!,
      }),
      candidates: unique,
    };
  }

  if (unique.length > 1) {
    return {
      kind: "needs_clarification",
      message: localizeProviderCopy("relay_confirm_two_customers", providerLanguage, {
        options: unique.join(" or "),
      }),
      candidates: unique,
    };
  }

  return {
    kind: "needs_clarification",
    message: localizeProviderCopy("relay_which_customer", providerLanguage),
    candidates: [],
  };
}
