// A customer's preferred time for an instant quote: picked at the end of the
// village quiz ("form") or by replying to the quote text ("text"). It is a
// tentative hold, not a booking: the provider confirms it.
//
// The hold lives on the ConversationEvent spine (kind schedule_change, source
// instant_quote_time_pick) and there is at most one per lead (see
// hold-ledger.ts). Its event id is the hold id. Every path reads it: the
// text-back checks it before composing, the briefing shows it to the provider
// agent, and any later pick for the same lead finds it and either does nothing
// (same time) or becomes a change request (different time), never a second hold.

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { resolveWallClockTimezone, timezoneOffsetMs, wallClockToInstant } from "@/lib/scheduling/wall-clock";

export const INSTANT_QUOTE_TIME_PICKED_EVENT = "comms/instant-quote.time-picked";

/** How long the text-back waits for a pick before offering open times instead. */
export const INSTANT_QUOTE_TIME_PICK_WAIT_SECONDS = 60;

/**
 * How long a pick that lands after the no-pick text still earns a follow-up.
 * Matches village's window for accepting picks (3 hours after the quote).
 */
export const INSTANT_QUOTE_LATE_PICK_WAIT = "3h";

export const TIME_PICK_EVENT_SOURCE = "instant_quote_time_pick";

/** A different time asked for after the lead already has a hold. Never a hold itself. */
export const HOLD_CHANGE_EVENT_SOURCE = "instant_quote_hold_change";

/** Where the hold came from: the quiz on the booking page, or a reply to the quote text. */
export type InstantQuoteHoldVia = "form" | "text";

export type InstantQuoteTimePick = {
  /** Wall-clock ISO: the UTC digits are the provider's clock face (09:00Z = 9 AM). */
  scheduledAt: string;
  /** "Tuesday at 9 AM", provider time. */
  label: string;
  /** The hold's ConversationEvent id, when read from the spine. */
  holdId?: string;
  /** Rows written before `via` existed came from the quiz. */
  via?: InstantQuoteHoldVia;
};

export type InstantQuoteTimePickedEventData = InstantQuoteTimePick & {
  tenantId: string;
  leadId: string;
};

type EventReader = Pick<Prisma.TransactionClient, "conversationEvent">;

/** The hold recorded for this lead, or null. Pass `db` to read inside a transaction. */
export async function findRecordedTimePick(
  tenantId: string,
  leadId: string,
  db: EventReader = prisma,
): Promise<InstantQuoteTimePick | null> {
  const row = await db.conversationEvent.findFirst({
    where: {
      tenantId,
      AND: [
        { metadata: { path: ["source"], equals: TIME_PICK_EVENT_SOURCE } },
        { metadata: { path: ["leadId"], equals: leadId } },
      ],
    },
    orderBy: { createdAt: "asc" },
    select: { id: true, metadata: true },
  });
  const meta = (row?.metadata ?? null) as Record<string, unknown> | null;
  if (!row || !meta || typeof meta.scheduledAt !== "string" || typeof meta.label !== "string") {
    return null;
  }
  return {
    scheduledAt: meta.scheduledAt,
    label: meta.label,
    holdId: row.id,
    via: meta.via === "text" ? "text" : "form",
  };
}

/** Same slot? Compares instants so "09:00Z" and "09:00:00.000Z" match. */
export function isSameTimePick(a: { scheduledAt: string }, b: { scheduledAt: string }): boolean {
  return new Date(a.scheduledAt).getTime() === new Date(b.scheduledAt).getTime();
}

/**
 * The stored wall-clock slot as an offset-aware ISO in the provider's zone,
 * the shape send_calendar_invite takes: 2026-10-27T09:00:00Z (wall clock) +
 * America/New_York -> "2026-10-27T09:00:00-04:00".
 */
export function wallClockToOffsetIso(scheduledAt: string, timezone: string | null | undefined): string {
  const wall = new Date(scheduledAt);
  const tz = resolveWallClockTimezone(timezone);
  const instant = wallClockToInstant(wall, tz);
  const offsetMin = Math.round(timezoneOffsetMs(instant.getTime(), tz) / 60_000);
  const sign = offsetMin < 0 ? "-" : "+";
  const abs = Math.abs(offsetMin);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return `${wall.toISOString().slice(0, 19)}${sign}${hh}:${mm}`;
}

const WEEKDAY_TAG = { en: "en-US", es: "es-US", uk: "uk-UA" } as const;

/** "Tuesday at 9 AM" / "martes a las 9:00" / "вівторок о 9:00" from a wall-clock ISO. */
export function formatTimePickLabel(
  scheduledAt: string,
  language: keyof typeof WEEKDAY_TAG,
): string {
  const d = new Date(scheduledAt);
  const weekday = new Intl.DateTimeFormat(WEEKDAY_TAG[language], {
    timeZone: "UTC",
    weekday: "long",
  }).format(d);
  const h = d.getUTCHours();
  const m = d.getUTCMinutes();
  if (language === "en") {
    const h12 = h % 12 === 0 ? 12 : h % 12;
    const period = h >= 12 ? "PM" : "AM";
    const time = m === 0 ? `${h12} ${period}` : `${h12}:${String(m).padStart(2, "0")} ${period}`;
    return `${weekday} at ${time}`;
  }
  const time = `${h}:${String(m).padStart(2, "0")}`;
  return language === "es" ? `${weekday} a las ${time}` : `${weekday} о ${time}`;
}

/** "Tue, Oct 27 at 9 AM" for provider-facing summaries that outlive the week. */
export function formatTimePickDated(scheduledAt: string): string {
  const d = new Date(scheduledAt);
  const date = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(d);
  return `${date} at ${formatTimePickLabel(scheduledAt, "en").split(" at ")[1]}`;
}
