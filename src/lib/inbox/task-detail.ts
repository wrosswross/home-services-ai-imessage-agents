// Task-centric detail for the Needs You pane: the ask, context to decide,
// and the durable delegation timeline.

import { Prisma } from "@prisma/client";

import { inferQuickActionHint, loadReferencedThread, resolveDraftDocument } from "@/lib/inbox/needs-you";
import {
  messageBodyText,
  stripInlineAttachmentMarkers,
  toInboxChannel,
} from "@/lib/inbox/format-thread-preview";
import type { InboxTaskEventKindUi, NeedsYouDerivedState, NeedsYouDetailResponse } from "@/lib/inbox/types";
import { extractLatestActionReceipt } from "@/lib/inbox/task-lifecycle";
import { prisma } from "@/lib/prisma";
import { parseRouteRequestChoice } from "@/lib/route-moves/route-needs-you";

type TimelineEvent = {
  id: string;
  kind: InboxTaskEventKindUi;
  body: string;
  delegateId: string | null;
  createdAt: Date;
};

/** Who has the ball, derived from the latest timeline event. */
export function deriveTaskState(events: TimelineEvent[]): NeedsYouDerivedState {
  const last = events[events.length - 1];
  if (!last) return "new";

  switch (last.kind) {
    case "provider_request":
      return "village_working";
    case "village_error":
      return "village_error";
    case "sweeper_nudge":
      return "needs_reply";
    case "village_reply":
      return inferQuickActionHint(last.body) ? "needs_reply" : "village_replied";
    case "action_receipt":
      return "village_replied";
    case "external_outcome":
      return "needs_reply";
    case "delivery_failure":
      return "needs_reply";
  }
}

export async function loadTaskDetail(
  tenantId: string,
  taskId: string,
): Promise<NeedsYouDetailResponse | null> {
  const task = await prisma.inboxTask.findFirst({
    where: { id: taskId, tenantId },
    select: {
      id: true,
      kind: true,
      status: true,
      title: true,
      preview: true,
      createdAt: true,
      referencedConversationId: true,
      subjectActorId: true,
      metadata: true,
    },
  });
  if (!task) return null;

  const [referencedThread, events, booking] = await Promise.all([
    loadReferencedThread(tenantId, task.referencedConversationId, task.subjectActorId),
    prisma.inboxTaskEvent.findMany({
      where: { taskId: task.id, tenantId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        kind: true,
        body: true,
        delegateId: true,
        createdAt: true,
        metadata: true,
      },
    }),
    loadBookingRef(task.metadata),
  ]);

  const draftDocument = await resolveDraftDocument(
    tenantId,
    task,
    referencedThread?.contactDisplayName ?? null,
  );

  // The triggering context: most recent inbound customer message + its photos.
  const latestInbound = await prisma.message.findFirst({
    where: { conversationId: task.referencedConversationId, direction: "inbound" },
    orderBy: { createdAt: "desc" },
    select: {
      body: true,
      bodyText: true,
      channel: true,
      createdAt: true,
      attachments: {
        select: { id: true, filename: true, mimeType: true, sizeBytes: true },
      },
    },
  });

  return {
    task: {
      id: task.id,
      kind: task.kind,
      status: task.status,
      title: task.title,
      preview: task.preview,
      createdAt: task.createdAt.toISOString(),
    },
    referencedThread,
    contextExcerpt: latestInbound
      ? {
          body: stripInlineAttachmentMarkers(
            messageBodyText({
              channel: toInboxChannel(latestInbound.channel),
              body: latestInbound.body,
              bodyText: latestInbound.bodyText,
            }),
          ),
          sentAt: latestInbound.createdAt.toISOString(),
          senderLabel: referencedThread?.contactDisplayName ?? "Customer",
          attachments: latestInbound.attachments,
        }
      : null,
    events: events.map((e) => ({
      id: e.id,
      kind: e.kind,
      body: e.body,
      delegateId: e.delegateId,
      createdAt: e.createdAt.toISOString(),
    })),
    derivedState: deriveTaskState(events),
    artifacts: parseTaskArtifacts(task.metadata),
    booking,
    addressReview: parseAddressReview(task.metadata),
    draftDocument,
    receipt: extractLatestActionReceipt(events),
    routeRequest: task.status === "open" ? parseRouteRequestChoice(task.metadata) : null,
  };
}

/**
 * Storefront quote-visit / booking requests (see receiveStorefrontBooking)
 * stash the originating `public.bookings` row id + quoteRequested flag on the
 * task's metadata. Pull those out and resolve the booking's CURRENT status
 * (raw SQL, read only) so the Needs
 * You detail pane reflects reality even if the booking was already
 * accepted/declined through another surface (e.g. the calendar) since this
 * task was created.
 */
function parseBookingRef(
  metadata: unknown,
): { bookingId: string; quoteRequested: boolean } | null {
  if (!metadata || typeof metadata !== "object") return null;
  const m = metadata as Record<string, unknown>;

  const bookingId = typeof m.bookingId === "string" ? m.bookingId : null;
  if (!bookingId) return null;

  return { bookingId, quoteRequested: m.quoteRequested === true };
}

async function loadBookingRef(
  metadata: unknown,
): Promise<NeedsYouDetailResponse["booking"]> {
  const ref = parseBookingRef(metadata);
  if (!ref) return null;

  const rows = await prisma.$queryRaw<Array<{ status: string }>>(Prisma.sql`
    SELECT status FROM public.bookings WHERE id = ${ref.bookingId}::uuid LIMIT 1
  `);
  const status = rows[0]?.status;
  if (!status) return null;

  return { id: ref.bookingId, status, quoteRequested: ref.quoteRequested };
}

function parseAddressReview(
  metadata: unknown,
): NeedsYouDetailResponse["addressReview"] {
  if (!metadata || typeof metadata !== "object") return null;
  const m = metadata as Record<string, unknown>;

  const addressUnresolved = m.addressUnresolved === true;
  if (!addressUnresolved) return null;

  return {
    customerId: typeof m.customerId === "string" ? m.customerId : null,
    bookingId: typeof m.bookingId === "string" ? m.bookingId : null,
    addressFreeText:
      typeof m.addressFreeText === "string" ? m.addressFreeText : null,
    addressUnresolved: true,
  };
}

function parseTaskArtifacts(
  metadata: unknown,
): NeedsYouDetailResponse["artifacts"] {
  if (!metadata || typeof metadata !== "object") return null;
  const m = metadata as Record<string, unknown>;

  const pending =
    typeof m.pendingRelayPreview === "string" ? m.pendingRelayPreview : null;

  const parseDocArtifact = (
    raw: unknown,
  ): {
    total: string | null;
    token: string | null;
    summary: string | null;
    publicUrl: string | null;
    pdfUrl: string | null;
  } | null => {
    if (!raw || typeof raw !== "object") return null;
    const q = raw as Record<string, unknown>;
    return {
      total: typeof q.total === "string" ? q.total : null,
      token: typeof q.token === "string" ? q.token : null,
      summary: typeof q.summary === "string" ? q.summary : null,
      publicUrl: typeof q.publicUrl === "string" ? q.publicUrl : null,
      pdfUrl: typeof q.pdfUrl === "string" ? q.pdfUrl : null,
    };
  };

  const quoteCreated = parseDocArtifact(m.quoteCreated);
  const invoiceCreated = parseDocArtifact(m.invoiceCreated);

  if (!pending && !quoteCreated && !invoiceCreated && m.relaySent !== true) {
    return null;
  }

  return {
    pendingRelayPreview: pending,
    quoteCreated,
    invoiceCreated,
    relaySent: m.relaySent === true ? true : null,
  };
}
