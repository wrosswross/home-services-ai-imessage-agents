// The one canonical customer dossier injected into every agent run that
// concerns a specific customer: memory, standing directives, open tasks,
// open commitments, recent cross-channel activity, and (when contact info
// is available) open jobs/quotes/invoices + CRM notes/custom fields + recent
// inbound snippets. One assembly path keeps homeowner, provider, and
// delegate agents on the same page.
//
// Prefers a pre-computed CustomerDossier when fresh; fails soft to
// live assembly. Applies a context budget (select → compress → order → isolate).

import { Prisma } from "@prisma/client";

import { formatActorDisplayName } from "@/lib/inbox/actor-display";
import { logger } from "@/lib/logger";
import {
  buildCustomerMemoryContext,
  buildDirectivesContext,
  buildMultiProviderContext,
} from "@/lib/memory/prompt-context";
import { prisma } from "@/lib/prisma";

import {
  applyBriefingBudget,
  salienceForSection,
  type BriefingSection,
  type BriefingSectionId,
  BRIEFING_CHAR_BUDGET,
} from "./briefing-budget";
import { buildCustomerOpsBundleSection } from "./customer-ops-bundle";
import {
  computeDossierVersionHash,
  isDossierFresh,
  loadCustomerDossier,
  loadNewestMemoryAt,
} from "./customer-dossier";

export type AgentBriefingInput = {
  tenantId: string | null;
  customerActorId: string | null;
  customerName?: string | null;
  perspective: "homeowner" | "provider";
  /** Optional contact hints: loaded from the actor when omitted. */
  phoneE164?: string | null;
  email?: string | null;
  /**
   * Customer thread to pull recent inbound snippets from.
   * Provider: referenced / active-customer conversation.
   * Homeowner: the homeowner's own conversation.
   */
  conversationId?: string | null;
  /**
   * Active provider business name for multi-provider awareness (homeowner
   * perspective only). When omitted, multi-provider context is skipped.
   */
  activeProviderName?: string | null;
  /**
   * Optional turn text for salience ranking. Callers may omit;
   * stable default priority applies.
   */
  turnHint?: string | null;
  /** Test/debug: skip dossier and always assemble live. */
  forceLive?: boolean;
};

const RECENT_EVENTS_LIMIT = 10;

export type BriefingDebugStats = {
  queryCount: number;
  sectionCount: number;
  assembledChars: number;
  source: "dossier" | "live";
  versionHash: string | null;
};

let briefingDebug: BriefingDebugStats | null = null;

/** Test-only: reset the last briefing debug counters. */
export function __resetBriefingDebug(): void {
  briefingDebug = null;
}

/** Test-only: read counters from the last buildAgentBriefing call. */
export function __getBriefingDebug(): BriefingDebugStats | null {
  return briefingDebug;
}

function bumpQuery(n = 1): void {
  if (briefingDebug) briefingDebug.queryCount += n;
}

function formatEventTime(date: Date): string {
  return date.toISOString().slice(0, 16).replace("T", " ");
}

type ActorContact = {
  displayName: string;
  phoneE164: string | null;
  email: string | null;
};

async function loadActorContact(customerActorId: string): Promise<ActorContact> {
  bumpQuery();
  const actor = await prisma.actor.findFirst({
    where: { id: customerActorId },
    select: {
      kind: true,
      firstName: true,
      lastName: true,
      phoneE164: true,
      email: true,
    },
  });
  if (!actor) {
    return { displayName: "the customer", phoneE164: null, email: null };
  }
  return {
    displayName: formatActorDisplayName(actor).displayName,
    phoneE164: actor.phoneE164,
    email: actor.email,
  };
}

async function buildEntityLinksSection(
  tenantId: string,
  customerActorId: string,
  customerName: string,
): Promise<string | null> {
  bumpQuery();
  const linked = await prisma.customerMemoryEntry.findMany({
    where: {
      tenantId,
      customerActorId,
      validUntil: null,
      OR: [
        { bookingId: { not: null } },
        { propertyKey: { not: null } },
        { crewMemberId: { not: null } },
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 8,
    select: {
      content: true,
      bookingId: true,
      propertyKey: true,
      crewMemberId: true,
    },
  });
  if (linked.length === 0) return null;

  const bookingIds = [
    ...new Set(linked.map((e) => e.bookingId).filter((id): id is string => Boolean(id))),
  ];

  const bookingSummaries = new Map<string, string>();
  if (bookingIds.length > 0) {
    bumpQuery();
    try {
      const rows = await prisma.$queryRaw<
        Array<{
          id: string;
          status: string;
          scheduled_at: Date;
          address_line_1: string | null;
        }>
      >`
        SELECT b.id::text AS id, b.status::text AS status, b.scheduled_at,
               b.address_line_1
        FROM public.bookings b
        WHERE b.provider_profile_id = ${tenantId}::uuid
          AND b.id IN (${Prisma.join(bookingIds.map((id) => Prisma.sql`${id}::uuid`))})
        LIMIT 8
      `;
      for (const row of rows) {
        const when = formatEventTime(new Date(row.scheduled_at));
        const addr = row.address_line_1?.trim() || "no address";
        bookingSummaries.set(
          row.id,
          `${row.status} · ${when} · ${addr}`,
        );
      }
    } catch (err) {
      logger.warn("agent_briefing.entity_booking_lookup_failed", {
        tenantId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const lines = linked.map((e) => {
    const bits: string[] = [];
    if (e.bookingId) {
      const summary = bookingSummaries.get(e.bookingId);
      bits.push(summary ? `booking ${summary}` : `bookingId=${e.bookingId}`);
    }
    if (e.propertyKey) bits.push(`property=${e.propertyKey}`);
    if (e.crewMemberId) bits.push(`crewMemberId=${e.crewMemberId}`);
    return `- ${e.content} (${bits.join("; ")})`;
  });

  return [
    `## Linked entities for ${customerName}`,
    "Memory facts tied to a booking, property, or crew member. Use these to answer same-address / same-crew questions.",
    ...lines,
  ].join("\n");
}

function section(
  id: BriefingSectionId,
  text: string | null | undefined,
  turnHint?: string | null,
): BriefingSection | null {
  if (!text?.trim()) return null;
  return {
    id,
    text,
    salience: salienceForSection(id, turnHint),
  };
}

export type LiveBriefingResult = {
  text: string | null;
  versionHash: string;
  sections: BriefingSection[];
};

/**
 * Live assembly path (no dossier). Also used by the dossier refresh job.
 * Exported for tests and Inngest refresh.
 */
export async function assembleAgentBriefingLive(
  input: AgentBriefingInput & { tenantId: string; customerActorId: string },
): Promise<LiveBriefingResult> {
  const { tenantId, customerActorId } = input;
  const turnHint = input.turnHint ?? null;

  const contact = await loadActorContact(customerActorId);
  const customerName = input.customerName?.trim() || contact.displayName;
  const phoneE164 = input.phoneE164?.trim() || contact.phoneE164;
  const email = input.email?.trim() || contact.email;

  // Count each parallel arm as one query for baseline instrumentation;
  // nested queries inside helpers are additional when those helpers bump.
  bumpQuery(6);
  const [
    memorySection,
    directivesSection,
    multiProviderSection,
    openTasks,
    openCommitments,
    recentEvents,
    opsSection,
    entityLinksSection,
    versionHash,
  ] = await Promise.all([
    buildCustomerMemoryContext(tenantId, customerActorId, customerName),
    buildDirectivesContext(tenantId, {
      customerActorId,
      customerName,
    }),
    input.perspective === "homeowner" && input.activeProviderName?.trim()
      ? buildMultiProviderContext(customerActorId, input.activeProviderName.trim())
      : Promise.resolve(null),
    prisma.inboxTask.findMany({
      where: {
        tenantId,
        status: { in: ["open", "processing"] },
        subjectActorId: customerActorId,
      },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { kind: true, title: true, createdAt: true },
    }),
    prisma.commitment.findMany({
      where: { tenantId, customerActorId, status: "open" },
      orderBy: { createdAt: "desc" },
      take: 8,
      select: { madeBy: true, content: true, dueAt: true },
    }),
    prisma.conversationEvent.findMany({
      where: { tenantId, customerActorId },
      orderBy: { createdAt: "desc" },
      take: RECENT_EVENTS_LIMIT,
      select: { kind: true, summary: true, createdAt: true, metadata: true },
    }),
    buildCustomerOpsBundleSection({
      tenantId,
      customerName,
      phoneE164,
      email,
      conversationId: input.conversationId ?? null,
    }),
    buildEntityLinksSection(tenantId, customerActorId, customerName),
    computeDossierVersionHash(tenantId, customerActorId),
  ]);
  // version hash itself runs 5 aggregates; count them
  bumpQuery(5);

  const sections: BriefingSection[] = [];
  const push = (id: BriefingSectionId, text: string | null | undefined) => {
    const s = section(id, text, turnHint);
    if (s) sections.push(s);
  };

  push("memory", memorySection);
  push("directives", directivesSection);
  push("multi_provider", multiProviderSection);
  push("entity_links", entityLinksSection);

  if (openTasks.length > 0) {
    push(
      "tasks",
      [
        `## Open provider tasks for ${customerName}`,
        ...openTasks.map(
          (t) => `- [${t.kind}] ${t.title} (since ${formatEventTime(t.createdAt)})`,
        ),
      ].join("\n"),
    );
  }

  if (openCommitments.length > 0) {
    push(
      "commitments",
      [
        `## Open promises involving ${customerName}`,
        "These were promised and are not done yet. Do NOT contradict them.",
        "Do NOT re-promise something already listed. Close the loop or escalate.",
        ...openCommitments.map((c) => {
          const due = c.dueAt ? ` (due ${formatEventTime(c.dueAt)})` : "";
          return `- [${c.madeBy}] ${c.content}${due}`;
        }),
      ].join("\n"),
    );
  }

  push("ops", opsSection);

  const lastDocument = recentEvents.find(
    (e) =>
      e.kind === "quote_sent" ||
      e.kind === "invoice_sent" ||
      e.kind === "invoice_paid",
  );
  if (lastDocument) {
    const meta =
      lastDocument.metadata && typeof lastDocument.metadata === "object"
        ? (lastDocument.metadata as Record<string, unknown>)
        : {};
    const publicUrl =
      typeof meta.publicUrl === "string"
        ? meta.publicUrl
        : typeof meta.public_url === "string"
          ? meta.public_url
          : null;
    const pdfUrl =
      typeof meta.pdfUrl === "string"
        ? meta.pdfUrl
        : typeof meta.pdf_url === "string"
          ? meta.pdf_url
          : null;
    push(
      "last_document",
      [
        `## Last document shared with ${customerName}`,
        `Kind: ${lastDocument.kind}`,
        `When: ${formatEventTime(lastDocument.createdAt)}`,
        `Summary: ${lastDocument.summary}`,
        publicUrl ? `Public link: ${publicUrl}` : null,
        pdfUrl ? `PDF: ${pdfUrl}` : null,
        "If they ask where the document is, share the Public link (and PDF if needed). Do not claim a file was attached unless Delivery confirmed it.",
      ]
        .filter((line): line is string => Boolean(line))
        .join("\n"),
    );
  }

  if (recentEvents.length > 0) {
    push(
      "recent_activity",
      [
        `## Recent activity for ${customerName} (all channels, newest first)`,
        "What already happened. Do not repeat completed actions or claim something happened that is not listed here.",
        ...recentEvents.map(
          (e) => `- ${formatEventTime(e.createdAt)} [${e.kind}] ${e.summary}`,
        ),
      ].join("\n"),
    );
  }

  const text = applyBriefingBudget(sections, BRIEFING_CHAR_BUDGET);
  return { text, versionHash, sections };
}

/**
 * Build the shared briefing block for a customer, or null when there is
 * nothing to say. Fail-soft: a briefing failure never blocks an agent run.
 * Prefers a fresh CustomerDossier; falls back to live assembly.
 */
export async function buildAgentBriefing(
  input: AgentBriefingInput,
): Promise<string | null> {
  if (!input.tenantId || !input.customerActorId) return null;
  const { tenantId, customerActorId } = input;

  briefingDebug = {
    queryCount: 0,
    sectionCount: 0,
    assembledChars: 0,
    source: "live",
    versionHash: null,
  };

  try {
    if (!input.forceLive) {
      bumpQuery();
      const dossier = await loadCustomerDossier(tenantId, customerActorId);
      if (dossier) {
        // Hot path: dossier row + one memory-max aggregate (not full version hash).
        bumpQuery();
        const newestMemoryAt = await loadNewestMemoryAt(
          tenantId,
          customerActorId,
        );
        if (
          isDossierFresh(dossier, {
            newestInputAt: newestMemoryAt,
          })
        ) {
          briefingDebug.source = "dossier";
          briefingDebug.assembledChars = dossier.briefingText.length;
          briefingDebug.sectionCount = 1;
          briefingDebug.versionHash = dossier.versionHash;
          return dossier.briefingText;
        }
      }
    }

    const live = await assembleAgentBriefingLive({
      ...input,
      tenantId,
      customerActorId,
    });
    briefingDebug.source = "live";
    briefingDebug.assembledChars = live.text?.length ?? 0;
    briefingDebug.sectionCount = live.sections.length;
    briefingDebug.versionHash = live.versionHash;
    return live.text;
  } catch (err) {
    logger.warn("agent_briefing.failed", {
      tenantId: input.tenantId,
      customerActorId: input.customerActorId,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export { BRIEFING_CHAR_BUDGET };
