// Needs You rows: open inbox_tasks pointing at customer or crew conversations.

import type { InboxTaskKind } from "@prisma/client";

import { formatActorDisplayName } from "@/lib/inbox/actor-display";
import { ensureProviderThread } from "@/lib/inbox/ensure-provider-thread";
import {
  toInboxChannel,
  truncatePreview,
} from "@/lib/inbox/format-thread-preview";
import type {
  InboxChannel,
  InboxQuickAction,
  NeedsYouListResponse,
  NeedsYouQuickActionHint,
  NeedsYouRecentCompletion,
  NeedsYouRow,
} from "@/lib/inbox/types";
import { RECENT_COMPLETION_STATUSES } from "@/lib/inbox/task-lifecycle";
import {
  buildDocumentPdfUrl,
  buildDocumentPublicUrl,
} from "@/lib/documents/document-delivery";
import { findTenantProviderActor } from "@/lib/identity/tenant-provider-actor";
import {
  countFreshNeedsYouTasks,
  countsForOwner,
  loadClassifiedNeedsYouTasks,
} from "@/lib/inbox/needs-you-freshness";
import { prisma } from "@/lib/prisma";
import { isSameCustomerName } from "@/lib/inbox/return-to-active-customer";
import { AUTOPAY_UNCONFIRMED_TITLE_PREFIX } from "@/lib/inbox/payment-events";
import {
  lookupDocumentByToken,
  lookupLatestDraftDocumentForCustomer,
} from "@/lib/provider/public-write";

type ToolCallRecord = {
  name?: string;
  input?: Record<string, unknown>;
  result?: unknown;
};

type ReferencedThread = {
  id: string;
  customerActorId: string | null;
  contactDisplayName: string;
  channel: InboxChannel;
};

/** @deprecated Needs You no longer scans provider_dm; kept for unit tests. */
export function isVillageMessage(input: {
  direction: "inbound" | "outbound";
  authorActorId: string | null;
  authorKind: string | null;
}): boolean {
  if (input.direction !== "outbound") return false;
  if (input.authorActorId === null) return true;
  return input.authorKind === "ai";
}

export function inferQuickActionHint(body: string): NeedsYouQuickActionHint | null {
  const trimmed = body.trim();
  const lower = trimmed.toLowerCase();

  if (/send it\?$/i.test(trimmed) || /ready to send\?$/i.test(trimmed)) {
    return "confirm";
  }

  if (lower.includes("which one?")) {
    return "choose";
  }

  if (trimmed.endsWith("?")) {
    return "review";
  }

  return null;
}

function inferHintFromTask(
  kind: InboxTaskKind,
  preview: string,
  title?: string,
): NeedsYouQuickActionHint | null {
  if (kind === "confirm_send") return "confirm";
  if (kind === "schedule_conflict") return "review";
  if (kind === "autopay_failed" || kind === "payment_disputed") return "review";
  if (kind === "callback_requested" && /^new booking from /i.test(title?.trim() ?? "")) {
    return "confirm";
  }
  return inferQuickActionHint(preview);
}

/**
 * What Vinny can do about this item, shown on the card as one tap. Most items
 * arrive as callback_requested (storefront leads, availability questions,
 * messages), so the title decides. Null when the app's own buttons are the
 * right answer (accepting a booking, fixing an address).
 */
export function suggestedQuickActionForTask(
  kind: InboxTaskKind,
  title = "",
): InboxQuickAction | null {
  const t = title.trim();
  switch (kind) {
    case "quote_requested":
      return "draft_quote";
    case "confirm_send":
      return "confirm_pending";
    case "schedule_conflict":
      return "propose_times";
    case "crew_attention":
      return "custom";
    // The card didn't go through: Vinny can text the pay link for the visit.
    // Unless Village couldn't confirm the charge: no pay link (it may have
    // gone through); the owner checks Stripe and tells Vinny.
    case "autopay_failed":
      return t.startsWith(AUTOPAY_UNCONFIRMED_TITLE_PREFIX) ? "custom" : "send_reminder";
    // Answered in Stripe; Vinny can help the owner gather what to send.
    case "payment_disputed":
    // Mark unresponsive, keep trying or call: the owner answers Vinny.
    case "lead_gone_quiet":
      return "custom";
    case "callback_requested":
      if (/quote request|a quote\b/i.test(t)) return "draft_quote";
      if (/^check availability/i.test(t)) return "propose_times";
      if (/^new booking from|^address needs review/i.test(t)) return null;
      return "custom";
    default:
      return null;
  }
}

/** Best-effort match of customer name mentioned in task preview text. */
export function matchReferencedThreadFromBody(
  body: string,
  candidates: ReferencedThread[],
): ReferencedThread | null {
  if (candidates.length === 0) return null;

  const lower = body.toLowerCase();

  for (const c of candidates) {
    const name = c.contactDisplayName.toLowerCase();
    if (name.length >= 3 && lower.includes(name)) {
      return c;
    }

    const first = name.split(/\s+/)[0];
    if (first && first.length >= 3 && lower.includes(first)) {
      return c;
    }
  }

  return null;
}

export async function loadReferencedThread(
  tenantId: string,
  conversationId: string,
  subjectActorId: string | null,
): Promise<ReferencedThread | null> {
  // Shared-number threads live under the house tenant, linked to the
  // provider (docs/switchboard.md); they are the provider's threads too.
  const conv = await prisma.conversation.findFirst({
    where: {
      id: conversationId,
      active: true,
      OR: [{ tenantId }, { linkedProviderProfileId: tenantId }],
    },
    select: {
      id: true,
      primaryChannel: true,
      mode: true,
      participants: {
        where: {
          removedAt: null,
          ...(subjectActorId
            ? { actorId: subjectActorId }
            : { role: { in: ["homeowner", "crew"] } }),
        },
        take: 1,
        select: {
          actorId: true,
          role: true,
          actor: {
            select: {
              firstName: true,
              lastName: true,
              phoneE164: true,
              email: true,
              kind: true,
            },
          },
        },
      },
    },
  });

  if (!conv) return null;

  const participant = conv.participants[0];
  const actor = participant?.actor;
  const displayName = actor
    ? formatActorDisplayName(actor).displayName
    : conv.mode === "crew_dm" || conv.mode === "team_group"
      ? "Crew"
      : "Customer";

  return {
    id: conv.id,
    customerActorId: participant?.actorId ?? subjectActorId,
    contactDisplayName: displayName,
    channel: toInboxChannel(conv.primaryChannel),
  };
}

/**
 * Pull a drafted-document reference out of an inbox task's merged metadata.
 * The agent's draft_quote / create_quote tools record `quoteCreated.token`
 * (and, when present, `invoiceCreated.token`) onto the task metadata. We only
 * carry the token here; the real id + total are resolved separately so the
 * dashboard can target the document for "Approve & send".
 */
export function extractDraftDocumentRef(
  metadata: unknown,
): {
  kind: "quote" | "invoice";
  token: string;
  publicUrl: string | null;
  pdfUrl: string | null;
} | null {
  if (!metadata || typeof metadata !== "object") return null;
  const m = metadata as Record<string, unknown>;

  const fromArtifact = (
    raw: unknown,
  ): { token: string; publicUrl: string | null; pdfUrl: string | null } | null => {
    if (!raw || typeof raw !== "object") return null;
    const rec = raw as Record<string, unknown>;
    const token = rec.token;
    if (typeof token !== "string" || token.length === 0) return null;
    return {
      token,
      publicUrl: typeof rec.publicUrl === "string" ? rec.publicUrl : null,
      pdfUrl: typeof rec.pdfUrl === "string" ? rec.pdfUrl : null,
    };
  };

  const quote = fromArtifact(m.quoteCreated);
  if (quote) return { kind: "quote", ...quote };

  const invoice = fromArtifact(m.invoiceCreated);
  if (invoice) return { kind: "invoice", ...invoice };

  return null;
}

/**
 * Resolve the live quote/invoice draft for a Needs You task (list or detail).
 * Prefers an explicit token on task metadata; falls back to the latest draft
 * for the customer name when the kind can be inferred from the task.
 */
export async function resolveDraftDocument(
  tenantId: string,
  task: { kind: string; title: string; metadata: unknown },
  customerName: string | null,
): Promise<NeedsYouRow["draftDocument"]> {
  const draftRef = extractDraftDocumentRef(task.metadata);
  if (draftRef) {
    const doc = await lookupDocumentByToken(tenantId, draftRef.kind, draftRef.token);
    if (doc) {
      return {
        kind: draftRef.kind,
        id: doc.id,
        totalCents: doc.totalCents,
        publicUrl:
          draftRef.publicUrl ?? buildDocumentPublicUrl(draftRef.kind, draftRef.token),
        pdfUrl: draftRef.pdfUrl ?? buildDocumentPdfUrl(draftRef.kind, draftRef.token),
      };
    }
  }

  const metaName =
    typeof (task.metadata as Record<string, unknown> | null)?.customerName === "string"
      ? String((task.metadata as Record<string, unknown>).customerName)
      : null;
  const resolvedName = customerName ?? metaName;

  const inferredKind: "quote" | "invoice" | null =
    task.kind === "quote_requested"
      ? "quote"
      : /\binvoice\b/i.test(task.title)
        ? "invoice"
        : /\bquote\b/i.test(task.title)
          ? "quote"
          : null;

  if (!resolvedName || !inferredKind) return null;

  const doc = await lookupLatestDraftDocumentForCustomer(
    tenantId,
    inferredKind,
    resolvedName,
    isSameCustomerName,
  );
  if (!doc) return null;

  return {
    kind: inferredKind,
    id: doc.id,
    totalCents: doc.totalCents,
    publicUrl: buildDocumentPublicUrl(inferredKind, doc.token),
    pdfUrl: buildDocumentPdfUrl(inferredKind, doc.token),
  };
}

async function resolveProviderThreadId(tenantId: string): Promise<string | null> {
  const providerActor = await findTenantProviderActor(tenantId);
  if (!providerActor) return null;

  try {
    return await ensureProviderThread({
      tenantId,
      providerActorId: providerActor.id,
      providerPhoneE164: providerActor.phoneE164,
    });
  } catch {
    return null;
  }
}

/** Oldest actionable item wins. Village owns richer domain ranking. */
export function pickRecommendedItemId(
  items: Array<{ id: string; sentAt: string }>,
): string | null {
  if (items.length === 0) return null;
  return [...items].sort((a, b) => {
    const byTime = a.sentAt.localeCompare(b.sentAt);
    return byTime !== 0 ? byTime : a.id.localeCompare(b.id);
  })[0]!.id;
}

const RECENT_COMPLETIONS_LIMIT = 5;

/**
 * List open/processing Needs You tasks for a tenant.
 * awaiting_outcome is not an unresolved provider action.
 */
/**
 * Count the actionable Needs You tasks that still count for the owner (fresh,
 * not a test lead; task-freshness.ts). Do not derive this from a list limit.
 */
export async function countNeedsYouTasks(
  tenantId: string,
  now: Date = new Date(),
): Promise<number> {
  return countFreshNeedsYouTasks(tenantId, now);
}

export type NeedsYouRowScope =
  /** Every actionable item, flagged (the Needs You list groups older ones). */
  | "all"
  /** Only items that count for the owner. */
  | "fresh"
  /** Only stale or test items. */
  | "older";

export async function listNeedsYouRows(
  tenantId: string,
  limit = 20,
  opts: { scope?: NeedsYouRowScope; now?: Date } = {},
): Promise<NeedsYouRow[]> {
  const scope = opts.scope ?? "all";
  const classified = await loadClassifiedNeedsYouTasks(tenantId, opts.now);
  const tasks = classified
    .filter((task) =>
      scope === "all" ? true : scope === "fresh" ? countsForOwner(task) : !countsForOwner(task),
    )
    .slice(0, limit);

  if (tasks.length === 0) return [];

  const providerThreadId = await resolveProviderThreadId(tenantId);
  const rows: NeedsYouRow[] = [];

  for (const task of tasks) {
    const referencedThread = await loadReferencedThread(
      tenantId,
      task.referencedConversationId,
      task.subjectActorId,
    );

    // Surface an agent-drafted quote/invoice (if any) so the dashboard can show
    // the amount and target the real document id on "Approve & send".
    const draftDocument = await resolveDraftDocument(
      tenantId,
      task,
      referencedThread?.contactDisplayName ?? null,
    );

    rows.push({
      id: task.id,
      kind: task.kind,
      status: task.status,
      title: task.title,
      preview: truncatePreview(task.preview),
      sentAt: task.createdAt.toISOString(),
      referencedThread,
      quickActionHint: inferHintFromTask(task.kind, task.preview, task.title),
      suggestedQuickAction: suggestedQuickActionForTask(task.kind, task.title),
      providerThreadId,
      draftDocument,
      stale: task.stale,
      staleReason: task.staleReason,
      isTest: task.isTest,
      requestedStartIso: task.requestedStartIso,
    });
  }

  return rows;
}

export async function listRecentCompletions(
  tenantId: string,
  limit = RECENT_COMPLETIONS_LIMIT,
): Promise<NeedsYouRecentCompletion[]> {
  const tasks = await prisma.inboxTask.findMany({
    where: {
      tenantId,
      status: { in: [...RECENT_COMPLETION_STATUSES] },
      resolvedAt: { not: null },
    },
    orderBy: { resolvedAt: "desc" },
    take: limit,
    select: {
      id: true,
      kind: true,
      status: true,
      title: true,
      resolvedAt: true,
    },
  });

  return tasks
    .filter(
      (task): task is typeof task & { status: "resolved" | "awaiting_outcome"; resolvedAt: Date } =>
        (task.status === "resolved" || task.status === "awaiting_outcome") &&
        task.resolvedAt !== null,
    )
    .map((task) => ({
      id: task.id,
      kind: task.kind,
      status: task.status,
      title: task.title,
      completedAt: task.resolvedAt.toISOString(),
    }));
}

export async function listNeedsYouList(
  tenantId: string,
  limit = 20,
): Promise<NeedsYouListResponse> {
  const [items, recentCompletions] = await Promise.all([
    listNeedsYouRows(tenantId, limit),
    listRecentCompletions(tenantId),
  ]);

  return {
    items,
    // Older (stale or test) items are never the one to do first.
    recommendedItemId: pickRecommendedItemId(
      items.filter((item) => countsForOwner({ stale: item.stale ?? false, isTest: item.isTest ?? false })),
    ),
    recentCompletions,
  };
}

// Legacy helpers retained for delegate reference resolution from provider_dm messages.
export function parseToolCalls(raw: unknown): ToolCallRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw as ToolCallRecord[];
}

export function extractIdsFromToolCalls(toolCalls: ToolCallRecord[]): {
  customerActorId: string | null;
  referencedConversationId: string | null;
} {
  for (const tc of toolCalls) {
    const input = tc.input ?? {};
    const customerActorId =
      typeof input.customerActorId === "string" ? input.customerActorId : null;
    const referencedConversationId =
      typeof input.referencedConversationId === "string"
        ? input.referencedConversationId
        : typeof input.conversationId === "string"
          ? input.conversationId
          : null;

    if (customerActorId || referencedConversationId) {
      return { customerActorId, referencedConversationId };
    }
  }
  return { customerActorId: null, referencedConversationId: null };
}
