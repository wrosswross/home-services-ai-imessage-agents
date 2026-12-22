// Auto-link a house-tenant homeowner_dm thread to a provider when attribution
// is unambiguous. Contact-button tokens remain the primary path; this is the
// fail-soft fallback for customers who already have booking/quote/CRM history
// (or an existing provider-tenant thread) but texted the shared number cold.
//
// When more than one provider could match, ask one clarifying
// question and resolve the answer via deterministic code (never model-filled).

import { type ConversationMode, Prisma } from "@prisma/client";

import {
  loadCollectedFacts,
  mergeCollectedFacts,
} from "@/lib/calendar/calendar-facts";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import {
  FIRST_SESSION_META_LEAD_FACT_KEY,
  readFirstSessionMetaLead,
} from "@/lib/first-session/state";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { loadLinkedProviderProfileId } from "@/lib/tools/homeowner/provider-link";

export type ProviderLinkCandidate = {
  providerProfileId: string;
  businessName: string;
};

export type BackfillProviderLinkResult =
  | {
      status: "linked";
      linkedProviderProfileId: string;
      businessName: string | null;
    }
  | {
      status: "needs_disambiguation";
      question: string;
      candidates: ProviderLinkCandidate[];
    }
  | { status: "noop" };

const PENDING_KEY = "pending_provider_link_candidates";

type PendingProviderLink = {
  candidates: ProviderLinkCandidate[];
  askedAt: string;
};

function parsePending(
  facts: Record<string, unknown>,
): PendingProviderLink | null {
  const raw = facts[PENDING_KEY];
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.candidates) || typeof obj.askedAt !== "string") {
    return null;
  }
  const candidates: ProviderLinkCandidate[] = [];
  for (const c of obj.candidates) {
    if (!c || typeof c !== "object") continue;
    const row = c as Record<string, unknown>;
    if (
      typeof row.providerProfileId === "string" &&
      typeof row.businessName === "string"
    ) {
      candidates.push({
        providerProfileId: row.providerProfileId,
        businessName: row.businessName,
      });
    }
  }
  if (candidates.length < 2) return null;
  return { candidates, askedAt: obj.askedAt };
}

function buildDisambiguationQuestion(
  candidates: ProviderLinkCandidate[],
): string {
  const lines = candidates.map(
    (c, i) => `${i + 1}) ${c.businessName || "Provider"}`,
  );
  return (
    `I found more than one business that might be yours. Reply with the number ` +
    `of the one you meant:\n${lines.join("\n")}`
  );
}

export async function loadBusinessNames(
  providerIds: string[],
): Promise<Map<string, string>> {
  if (providerIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<
    Array<{ id: string; business_name: string | null }>
  >(Prisma.sql`
    SELECT id, business_name
    FROM public.provider_profiles
    WHERE id = ANY(${providerIds}::uuid[])
  `);
  const map = new Map<string, string>();
  for (const row of rows) {
    map.set(row.id, row.business_name?.trim() || "Provider");
  }
  return map;
}

async function writeLink(opts: {
  conversationId: string;
  actorId: string;
  linkedProviderProfileId: string;
  actorFirstName: string | null;
  businessName: string | null;
  source: string;
}): Promise<BackfillProviderLinkResult> {
  await prisma.conversation.update({
    where: { id: opts.conversationId },
    data: { linkedProviderProfileId: opts.linkedProviderProfileId },
  });

  await prisma.conversationEvent.create({
    data: {
      tenantId: opts.linkedProviderProfileId,
      conversationId: opts.conversationId,
      customerActorId: opts.actorId,
      kind: "customer_inquiry",
      summary: `Auto-linked thread from ${opts.actorFirstName ?? "a homeowner"} to ${opts.businessName ?? "provider"}.`,
      metadata: { source: opts.source },
    },
  });

  await mergeCollectedFacts(opts.conversationId, {
    [PENDING_KEY]: null,
  });

  return {
    status: "linked",
    linkedProviderProfileId: opts.linkedProviderProfileId,
    businessName: opts.businessName,
  };
}

/**
 * Deterministic resolution of a pending multi-match clarification.
 * Matches "1"/"2"/… or a unique business-name substring. Never trusts the model.
 */
export async function resolvePendingProviderLink(input: {
  conversationId: string;
  actorId: string;
  body: string;
}): Promise<BackfillProviderLinkResult> {
  const facts = await loadCollectedFacts(input.conversationId);
  const pending = parsePending(facts);
  if (!pending) return { status: "noop" };

  const text = (input.body ?? "").trim().toLowerCase();
  if (!text) return { status: "noop" };

  let match: ProviderLinkCandidate | null = null;

  const numberMatch = text.match(/^\s*([1-9]\d*)\s*[.)]?\s*$/);
  if (numberMatch) {
    const idx = Number(numberMatch[1]) - 1;
    if (idx >= 0 && idx < pending.candidates.length) {
      match = pending.candidates[idx]!;
    }
  }

  if (!match) {
    const nameHits = pending.candidates.filter((c) =>
      text.includes(c.businessName.toLowerCase()),
    );
    if (nameHits.length === 1) {
      match = nameHits[0]!;
    }
  }

  // No clear match: leave pending in place for a later numbered reply and
  // let the normal agent turn continue (do not re-ask every message).
  if (!match) {
    return { status: "noop" };
  }

  const actor = await prisma.actor.findUnique({
    where: { id: input.actorId },
    select: { firstName: true },
  });

  return writeLink({
    conversationId: input.conversationId,
    actorId: input.actorId,
    linkedProviderProfileId: match.providerProfileId,
    actorFirstName: actor?.firstName ?? null,
    businessName: match.businessName,
    source: "disambiguation_reply",
  });
}

// Never an actor id: a phone with no actor yet has no comms threads.
const NIL_UUID = "00000000-0000-0000-0000-00000000ffff";

/**
 * Providers that already have this number as a customer: recent bookings,
 * quotes, invoices and CRM rows, plus their own comms threads with the actor.
 * The first reply on a house thread links to the provider when there is one.
 */
export async function findProviderCustomerIds(
  phone: string,
  actorId: string | null,
): Promise<string[]> {
  const candidates = await prisma.$queryRaw<
    Array<{ provider_profile_id: string }>
  >(Prisma.sql`
    SELECT DISTINCT provider_profile_id
    FROM (
      -- Recent bookings: denormalized phone or linked user phone
      SELECT b.provider_profile_id
      FROM public.bookings b
      LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
      LEFT JOIN public.users u ON u.id = cp.user_id
      WHERE (b.customer_phone = ${phone} OR u.phone = ${phone})
        AND (
          b.created_at >= NOW() - INTERVAL '90 days'
          OR b.scheduled_at >= NOW() - INTERVAL '90 days'
        )

      UNION

      SELECT q.provider_profile_id
      FROM public.quotes q
      WHERE q.customer_phone = ${phone}
        AND q.created_at >= NOW() - INTERVAL '90 days'

      UNION

      SELECT i.provider_profile_id
      FROM public.invoices i
      WHERE i.customer_phone = ${phone}
        AND i.created_at >= NOW() - INTERVAL '90 days'

      UNION

      SELECT c.provider_profile_id
      FROM public.customers c
      WHERE c.phone = ${phone}
        AND c.created_at >= NOW() - INTERVAL '90 days'

      UNION

      -- Existing provider-tenant comms threads that already include this actor
      SELECT COALESCE(conv.linked_provider_profile_id, conv.tenant_id)
        AS provider_profile_id
      FROM comms.conversation_participants cp
      JOIN comms.conversations conv ON conv.id = cp.conversation_id
      WHERE cp.actor_id = ${actorId ?? NIL_UUID}::uuid
        AND conv.tenant_id <> ${VILLAGE_HOUSE_TENANT_ID}::uuid
    ) candidates
    WHERE provider_profile_id IS NOT NULL
      AND provider_profile_id <> ${VILLAGE_HOUSE_TENANT_ID}::uuid
  `);

  return [...new Set(candidates.map((r) => r.provider_profile_id).filter(Boolean))];
}

export async function backfillProviderLink(input: {
  conversationId: string;
  actorId: string;
  tenantId: string;
  mode: ConversationMode;
}): Promise<BackfillProviderLinkResult> {
  try {
    // Dedicated-endpoint / provider-tenant threads already carry identity.
    if (
      input.mode !== "homeowner_dm" ||
      input.tenantId !== VILLAGE_HOUSE_TENANT_ID
    ) {
      return { status: "noop" };
    }

    const alreadyLinked = await loadLinkedProviderProfileId(input.conversationId);
    if (alreadyLinked) return { status: "noop" };

    // Already asked: do not re-ask. Inbound resolves the reply separately.
    const facts = await loadCollectedFacts(input.conversationId);
    if (parsePending(facts)) {
      return { status: "noop" };
    }

    const actor = await prisma.actor.findUnique({
      where: { id: input.actorId },
      select: { phoneE164: true, firstName: true },
    });
    const phone = actor?.phoneE164?.trim() || null;
    if (!phone) return { status: "noop" };

    // A lead from Village's own ads also sits on a provider's board as a copy
    //. That copy never claims the thread: their replies
    // stay with the prospect agent.
    const mirror =
      readFirstSessionMetaLead(facts[FIRST_SESSION_META_LEAD_FACT_KEY])?.mirrorProviderProfileId ?? null;
    const distinctIds = (await findProviderCustomerIds(phone, input.actorId)).filter(
      (id) => id !== mirror,
    );

    if (distinctIds.length === 0) return { status: "noop" };

    if (distinctIds.length === 1) {
      const linkedProviderProfileId = distinctIds[0]!;
      const names = await loadBusinessNames([linkedProviderProfileId]);
      return writeLink({
        conversationId: input.conversationId,
        actorId: input.actorId,
        linkedProviderProfileId,
        actorFirstName: actor?.firstName ?? null,
        businessName: names.get(linkedProviderProfileId) ?? null,
        source: "auto_link",
      });
    }

    // 2+ matches: ask one clarifying question (deterministic answer path).
    const names = await loadBusinessNames(distinctIds);
    const linkCandidates: ProviderLinkCandidate[] = distinctIds.map((id) => ({
      providerProfileId: id,
      businessName: names.get(id) ?? "Provider",
    }));
    const question = buildDisambiguationQuestion(linkCandidates);

    await mergeCollectedFacts(input.conversationId, {
      [PENDING_KEY]: {
        candidates: linkCandidates,
        askedAt: new Date().toISOString(),
      },
    });

    logger.info("inbound.provider_link_disambiguation_needed", {
      conversationId: input.conversationId,
      candidateCount: linkCandidates.length,
    });

    return {
      status: "needs_disambiguation",
      question,
      candidates: linkCandidates,
    };
  } catch (err) {
    logger.warn("inbound.backfill_provider_link_failed", {
      conversationId: input.conversationId,
      actorId: input.actorId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { status: "noop" };
  }
}
