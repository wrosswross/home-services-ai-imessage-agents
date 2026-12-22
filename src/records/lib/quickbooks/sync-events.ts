import "server-only";

import type {
  QuickBooksLinkKind,
  QuickBooksSyncAction,
  QuickBooksSyncStatus,
} from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";

/**
 * quickbooks_sync_events: one row per push or decision. The owner's alerts
 * and the Activity lines read these. A failure that
 * repeats on every run is written once, not once an hour.
 */

export const SYNC_EVENT_RETENTION_DAYS = 90;

export type SyncEventInput = {
  connectionId: string;
  linkId?: string | null;
  villageKind: QuickBooksLinkKind;
  villageId: string;
  action: QuickBooksSyncAction;
  status: QuickBooksSyncStatus;
  errorCode?: string | null;
  intuitTid?: string | null;
  message?: string | null;
  /** The Needs You change this event calls for didn't reach comms (needs-you.ts). */
  needsYouUnsent?: boolean;
};

export type LastEvent = {
  status: QuickBooksSyncStatus;
  errorCode: string | null;
  /** Set when read from the table (or written by recordSyncEvent). */
  id?: string;
  action?: QuickBooksSyncAction;
  needsYouUnsent?: boolean;
};

/** The newest event per record, keyed `${kind}:${villageId}`. */
export async function loadLastEvents(
  connectionId: string,
  villageIds: readonly string[],
): Promise<Map<string, LastEvent>> {
  if (villageIds.length === 0) return new Map();
  const rows = await prisma.quickBooksSyncEvent.findMany({
    where: { connectionId, villageId: { in: [...villageIds] } },
    orderBy: { createdAt: "desc" },
    distinct: ["villageKind", "villageId"],
    select: {
      id: true,
      villageKind: true,
      villageId: true,
      action: true,
      status: true,
      errorCode: true,
      needsYouUnsent: true,
    },
  });
  return new Map(
    rows.map((row) => [
      `${row.villageKind}:${row.villageId}`,
      {
        id: row.id,
        action: row.action,
        status: row.status,
        errorCode: row.errorCode,
        needsYouUnsent: row.needsYouUnsent,
      },
    ]),
  );
}

/** Writes one event; answers its id. */
export async function recordSyncEvent(input: SyncEventInput): Promise<string | null> {
  const row = await prisma.quickBooksSyncEvent.create({
    data: {
      connectionId: input.connectionId,
      linkId: input.linkId ?? null,
      villageKind: input.villageKind,
      villageId: input.villageId,
      action: input.action,
      status: input.status,
      errorCode: input.errorCode?.slice(0, 40) ?? null,
      intuitTid: input.intuitTid?.slice(0, 100) ?? null,
      message: input.message?.slice(0, 500) ?? null,
      needsYouUnsent: input.needsYouUnsent ?? false,
    },
    select: { id: true },
  });
  return row?.id ?? null;
}

/** Marks events as sent to (or still owed to) comms. */
export async function setNeedsYouUnsent(ids: readonly string[], unsent: boolean): Promise<void> {
  if (ids.length === 0) return;
  await prisma.quickBooksSyncEvent.updateMany({
    where: { id: { in: [...ids] } },
    data: { needsYouUnsent: unsent },
  });
}

export type UnsentEvent = {
  id: string;
  villageKind: QuickBooksLinkKind;
  villageId: string;
  action: QuickBooksSyncAction;
  status: QuickBooksSyncStatus;
  createdAt: Date;
};

/**
 * Invoice and payment events whose Needs You change comms hasn't got yet,
 * oldest first, one page at a time. Paged with Prisma's cursor on the last
 * row's id (as the invoice pager does), so Postgres compares (created_at, id)
 * at its own microsecond precision: a JavaScript Date only holds
 * milliseconds, and rows written in the same millisecond would otherwise
 * repeat page after page. The cursor row is found by id alone, so it can
 * already be marked sent.
 */
export async function loadUnsentNeedsYou(
  connectionId: string,
  options: { take?: number; afterId?: string | null } = {},
): Promise<UnsentEvent[]> {
  const afterId = options.afterId ?? null;
  return prisma.quickBooksSyncEvent.findMany({
    where: {
      connectionId,
      needsYouUnsent: true,
      villageKind: { in: ["invoice", "invoice_payment"] },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: options.take ?? 100,
    ...(afterId ? { cursor: { id: afterId }, skip: 1 } : {}),
    select: {
      id: true,
      villageKind: true,
      villageId: true,
      action: true,
      status: true,
      createdAt: true,
    },
  });
}

/** Writes the event unless the record's newest event already says the same thing. */
export async function recordSyncEventOnce(
  input: SyncEventInput,
  last: Map<string, LastEvent>,
): Promise<void> {
  const key = `${input.villageKind}:${input.villageId}`;
  const previous = last.get(key);
  if (
    previous &&
    previous.status === input.status &&
    previous.errorCode === (input.errorCode ?? null)
  ) {
    return;
  }
  await recordSyncEvent(input);
  last.set(key, { status: input.status, errorCode: input.errorCode ?? null });
}

export async function pruneSyncEvents(now: Date = new Date()): Promise<number> {
  const before = new Date(now.getTime() - SYNC_EVENT_RETENTION_DAYS * 24 * 3600 * 1000);
  const { count } = await prisma.quickBooksSyncEvent.deleteMany({
    where: { createdAt: { lt: before } },
  });
  return count;
}
