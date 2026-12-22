// Today's to-do list for the Village assistant's guided session.
//
// The list is never stored as a list. Each call derives it fresh from the
// sources that already exist (today's bookings, open Needs You tasks,
// unpaid invoices, quotes waiting on a reply, unread customer threads) and
// then overlays what the provider already did about each item from
// comms.assistant_todo_item_states. That keeps the list honest: when an
// invoice gets paid or a task gets resolved elsewhere, it simply stops
// appearing, and a "done" mark on a job that then gets rescheduled does
// not carry over to the new day because the item key includes the date.
//
// SAFETY RULE: every query filters by tenantId (provider_profile_id).

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { listNeedsYouRows } from "@/lib/inbox/needs-you";
import { cameInClause, requestedTimeClause } from "@/lib/inbox/needs-you-dates";
import { listUnreadCustomerThreads } from "@/lib/inbox/briefing";
import { getTodaysBookings } from "@/lib/provider/provider-data";
import {
  formatBookingWallClock,
  getProviderTimezone,
  getZonedParts,
  startOfDayInTimezone,
} from "@/lib/scheduling/timezone";
import { wallClockToInstant } from "@/lib/scheduling/wall-clock";
import { card } from "@/lib/tools/shared/card";
import type { ToolTodoListUi } from "@/lib/tools/shared/tool-ui-output";

export type TodoItemSource =
  "job" | "needs_you" | "invoice" | "quote" | "thread";

export type TodoItemStatus = "open" | "done" | "deferred" | "dismissed";

export type TodoItem = {
  /** Stable key, e.g. `invoice:<id>` or `job:<bookingId>:<dateKey>`. */
  key: string;
  source: TodoItemSource;
  /** Short imperative title, e.g. "Nudge Dana Whitfield". */
  title: string;
  /** One line of context, e.g. "Gutter cleaning, invoiced Aug 24, 9 days overdue". */
  detail: string;
  entityId: string;
  customerName: string | null;
  amountCents: number | null;
  /** Lower sorts first. */
  rank: number;
  status: TodoItemStatus;
  note: string | null;
  deferUntil: Date | null;
};

export type TodoList = {
  dateKey: string;
  dateLabel: string;
  timezone: string;
  items: TodoItem[];
};

export type TodoItemStateRow = {
  itemKey: string;
  status: "done" | "deferred" | "dismissed";
  note: string | null;
  deferUntil: Date | null;
};

const CENTS = (n: unknown) => Math.round(Number(n ?? 0));

function dateKeyInTimezone(date: Date, timezone: string): string {
  const parts = getZonedParts(date, timezone);
  const mm = String(parts.month).padStart(2, "0");
  const dd = String(parts.day).padStart(2, "0");
  return `${parts.year}-${mm}-${dd}`;
}

function formatDollars(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", {
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

function daysBetween(from: Date, to: Date): number {
  return Math.max(0, Math.floor((to.getTime() - from.getTime()) / 86_400_000));
}

// ─── Sources ──────────────────────────────────────────────────────────────────

async function fetchUnpaidInvoices(tenantId: string, now: Date) {
  type Row = {
    id: string;
    invoice_number: string;
    customer_name: string;
    total_cents: number;
    sent_at: Date | null;
    due_at: Date | null;
    status: string;
  };
  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT i.id, i.invoice_number, i.customer_name, i.total_cents, i.sent_at, i.due_at, i.status
    FROM public.invoices i
    WHERE i.provider_profile_id = ${tenantId}::uuid
      AND i.status IN ('sent', 'viewed', 'overdue')
    ORDER BY i.sent_at ASC NULLS LAST
    LIMIT 10
  `);
  return rows.map((r) => {
    const sentAt = r.sent_at ? new Date(r.sent_at) : null;
    const dueAt = r.due_at ? new Date(r.due_at) : null;
    const overdueDays = dueAt
      ? daysBetween(dueAt, now)
      : sentAt
        ? daysBetween(sentAt, now)
        : 0;
    const isOverdue =
      r.status === "overdue" ||
      (dueAt != null && dueAt.getTime() < now.getTime());
    return {
      id: r.id,
      number: r.invoice_number,
      customerName: r.customer_name,
      totalCents: CENTS(r.total_cents),
      sentAt,
      overdueDays,
      isOverdue,
    };
  });
}

async function fetchQuotesAwaitingReply(tenantId: string, now: Date) {
  type Row = {
    id: string;
    customer_name: string;
    total_cents: number;
    sent_at: Date | null;
  };
  const cutoff = new Date(now.getTime() - 24 * 3_600_000).toISOString();
  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT q.id, q.customer_name, q.total_cents, q.sent_at
    FROM public.quotes q
    WHERE q.provider_profile_id = ${tenantId}::uuid
      AND q.status IN ('sent', 'viewed')
      AND q.sent_at < ${cutoff}::timestamptz
    ORDER BY q.sent_at ASC
    LIMIT 10
  `);
  return rows.map((r) => ({
    id: r.id,
    customerName: r.customer_name,
    totalCents: CENTS(r.total_cents),
    daysWaiting: r.sent_at ? daysBetween(new Date(r.sent_at), now) : 0,
  }));
}

export async function loadTodoItemStates(
  tenantId: string,
  keys: string[],
): Promise<Map<string, TodoItemStateRow>> {
  if (keys.length === 0) return new Map();
  const rows = await prisma.$queryRaw<TodoItemStateRow[]>(Prisma.sql`
    SELECT
      item_key AS "itemKey",
      status::text AS "status",
      note,
      defer_until AS "deferUntil"
    FROM comms.assistant_todo_item_states
    WHERE tenant_id = ${tenantId}::uuid
      AND item_key IN (${Prisma.join(keys)})
  `);
  return new Map(rows.map((row) => [row.itemKey, row]));
}

/** "Came in Jul 16, asked for Tue, Nov 24 at 7 AM (already past): preview". */
function todoNeedsYouDetail(
  task: { sentAt: string; requestedStartIso?: string | null; preview: string },
  timezone: string,
  now: Date,
): string {
  const when = `${cameInClause(task.sentAt, timezone, now)}${requestedTimeClause(
    task.requestedStartIso,
    timezone,
    now,
  )}`.replace(/^, /, "");
  if (!when) return task.preview;
  const sentence = when.charAt(0).toUpperCase() + when.slice(1);
  return task.preview ? `${sentence}: ${task.preview}` : sentence;
}

// ─── Builder ─────────────────────────────────────────────────────────────────

export async function buildTodoList(
  tenantId: string,
  now: Date = new Date(),
): Promise<TodoList> {
  const timezone = await getProviderTimezone(tenantId);
  const dateKey = dateKeyInTimezone(now, timezone);
  const dateLabel = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(now);

  const [bookings, needsYou, invoices, quotes, threads] = await Promise.all([
    getTodaysBookings(tenantId, now),
    listNeedsYouRows(tenantId, 20, { scope: "fresh", now }),
    fetchUnpaidInvoices(tenantId, now),
    fetchQuotesAwaitingReply(tenantId, now),
    listUnreadCustomerThreads(tenantId, 10, now),
  ]);

  const items: TodoItem[] = [];

  // Unread customer texts: fastest to clear, and a customer is waiting.
  for (const thread of threads) {
    items.push({
      key: `thread:${thread.conversationId}`,
      source: "thread",
      title: `Text ${thread.contactName} back`,
      detail: thread.preview,
      entityId: thread.conversationId,
      customerName: thread.contactName,
      amountCents: null,
      rank: 10,
      status: "open",
      note: null,
      deferUntil: null,
    });
  }

  // Money that is late.
  for (const inv of invoices) {
    if (!inv.isOverdue) continue;
    items.push({
      key: `invoice:${inv.id}`,
      source: "invoice",
      title: `Nudge ${inv.customerName}, ${formatDollars(inv.totalCents)}`,
      detail: `${inv.number}, ${inv.overdueDays === 0 ? "due today" : `${inv.overdueDays} day${inv.overdueDays === 1 ? "" : "s"} overdue`}`,
      entityId: inv.id,
      customerName: inv.customerName,
      amountCents: inv.totalCents,
      rank: 20,
      status: "open",
      note: null,
      deferUntil: null,
    });
  }

  // Decisions waiting on the provider.
  for (const task of needsYou) {
    items.push({
      key: `task:${task.id}`,
      source: "needs_you",
      title: task.title,
      // Vinny says when an item came in and never reads a past requested time
      // as next week.
      detail: todoNeedsYouDetail(task, timezone, now),
      entityId: task.id,
      customerName: task.referencedThread?.contactDisplayName ?? null,
      amountCents: task.draftDocument?.totalCents ?? null,
      rank: 30,
      status: "open",
      note: null,
      deferUntil: null,
    });
  }

  // Quotes the customer has not answered.
  for (const quote of quotes) {
    items.push({
      key: `quote:${quote.id}`,
      source: "quote",
      title: `Follow up on ${quote.customerName}'s quote, ${formatDollars(quote.totalCents)}`,
      detail: `Sent ${quote.daysWaiting} day${quote.daysWaiting === 1 ? "" : "s"} ago, no reply yet`,
      entityId: quote.id,
      customerName: quote.customerName,
      amountCents: quote.totalCents,
      rank: 40,
      status: "open",
      note: null,
      deferUntil: null,
    });
  }

  // Invoices sent but not yet due: lighter touch, after the rest.
  for (const inv of invoices) {
    if (inv.isOverdue) continue;
    items.push({
      key: `invoice:${inv.id}`,
      source: "invoice",
      title: `Check on ${inv.customerName}, ${formatDollars(inv.totalCents)}`,
      detail: `${inv.number}, sent, not paid yet`,
      entityId: inv.id,
      customerName: inv.customerName,
      amountCents: inv.totalCents,
      rank: 50,
      status: "open",
      note: null,
      deferUntil: null,
    });
  }

  // Today's jobs, in time order. A completed booking is already done.
  for (const b of bookings) {
    const name = [b.customerFirstName, b.customerLastName]
      .filter(Boolean)
      .join(" ")
      .trim();
    // scheduledAt is the stored wall-clock slot: print its clock face, and
    // convert it to a real instant only for the "hours from now" rank.
    const time = formatBookingWallClock(b.scheduledAt);
    const startsAt = wallClockToInstant(b.scheduledAt, timezone);
    const done = b.status === "completed";
    items.push({
      key: `job:${b.id}:${dateKey}`,
      source: "job",
      title: `${time} ${b.serviceCategoryName ?? "Job"}${name ? ` for ${name}` : ""}`,
      detail: [b.addressLine1, b.city].filter(Boolean).join(", "),
      entityId: b.id,
      customerName: name || null,
      amountCents: b.quotedAmountCents ?? null,
      rank:
        60 +
        Math.min(
          39,
          Math.max(
            0,
            Math.floor((startsAt.getTime() - now.getTime()) / 3_600_000),
          ),
        ),
      status: done ? "done" : "open",
      note: null,
      deferUntil: null,
    });
  }

  // Overlay what the provider already decided.
  const states = await loadTodoItemStates(
    tenantId,
    items.map((item) => item.key),
  );
  for (const item of items) {
    // Source truth wins over stale overlay state. A completed job stays done.
    if (item.status === "done") continue;
    const state = states.get(item.key);
    if (!state) continue;
    if (state.status === "deferred") {
      const until = state.deferUntil ? new Date(state.deferUntil) : null;
      if (until && until.getTime() <= now.getTime()) continue; // deferral expired, back to open
      item.status = "deferred";
      item.deferUntil = until;
    } else {
      item.status = state.status;
    }
    item.note = state.note;
  }

  items.sort((a, b) => a.rank - b.rank);
  return { dateKey, dateLabel, timezone, items };
}

// ─── State writes ────────────────────────────────────────────────────────────

export async function setTodoItemState(
  tenantId: string,
  itemKey: string,
  status: "done" | "deferred" | "dismissed",
  opts: { note?: string | null; deferUntil?: Date | null } = {},
): Promise<void> {
  const note = opts.note ?? null;
  const deferUntil = status === "deferred" ? (opts.deferUntil ?? null) : null;
  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO comms.assistant_todo_item_states
      (tenant_id, item_key, status, note, defer_until)
    VALUES (
      ${tenantId}::uuid,
      ${itemKey},
      ${status}::comms."AssistantTodoItemStatus",
      ${note},
      ${deferUntil}
    )
    ON CONFLICT (tenant_id, item_key)
    DO UPDATE SET
      status = EXCLUDED.status,
      note = EXCLUDED.note,
      defer_until = EXCLUDED.defer_until,
      updated_at = now()
  `);
}

export async function clearTodoItemState(
  tenantId: string,
  itemKey: string,
): Promise<void> {
  await prisma.$executeRaw(Prisma.sql`
    DELETE FROM comms.assistant_todo_item_states
    WHERE tenant_id = ${tenantId}::uuid
      AND item_key = ${itemKey}
  `);
}

/** Start of the day `days` from now in the provider's timezone. */
export function deferUntilDate(
  now: Date,
  timezone: string,
  days: number,
): Date {
  const start = startOfDayInTimezone(now, timezone);
  // Re-resolve the target midnight so a DST boundary cannot shift the
  // deferral to 11pm or 1am in the provider's timezone.
  const targetDayProbe = new Date(
    start.getTime() + Math.max(1, days) * 86_400_000 + 12 * 3_600_000,
  );
  return startOfDayInTimezone(targetDayProbe, timezone);
}

// ─── Presentation ────────────────────────────────────────────────────────────

export function openTodoItems(list: TodoList): TodoItem[] {
  return list.items.filter((item) => item.status === "open");
}

export function formatTodoListText(list: TodoList): string {
  const open = openTodoItems(list);
  const done = list.items.filter((i) => i.status === "done");
  const deferred = list.items.filter((i) => i.status === "deferred");
  const dismissed = list.items.filter((i) => i.status === "dismissed");
  const lines: string[] = [];
  lines.push(
    `Today's to-do list (${list.dateKey}): ${list.items.length} items, ${done.length} done, ${deferred.length} deferred, ${dismissed.length} dismissed, ${open.length} open.`,
  );
  if (open.length === 0) {
    lines.push("Nothing open. The list is clear.");
  } else {
    lines.push("Open, in suggested order:");
    open.forEach((item, i) => {
      lines.push(
        `${i + 1}. [${item.key}] (${item.source}) ${item.title}. ${item.detail}`,
      );
    });
  }
  if (deferred.length > 0) {
    lines.push(
      `Deferred: ${deferred.map((i) => `${i.title}${i.deferUntil ? ` until ${i.deferUntil.toISOString().slice(0, 10)}` : ""}`).join("; ")}`,
    );
  }
  return lines.join("\n");
}

export function buildTodoListUi(list: TodoList): ToolTodoListUi | null {
  return card("todo_list", {
    dateKey: list.dateKey,
    dateLabel: list.dateLabel,
    items: list.items.map((item) => ({
      key: item.key,
      title: item.title,
      source: item.source,
      status: item.status,
      amountCents: item.amountCents,
    })),
  });
}
