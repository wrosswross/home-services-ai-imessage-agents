// "What's my day" chat card: today's jobs in
// order with time, customer, service and address, and a status line (Done
// and paid, Up next). The app's primary button is "Directions to next",
// which opens maps to the next unfinished stop; village builds that link
// from `directionsAddress`. Drive time is left out: no tool provides it yet.

import { Prisma } from "@prisma/client";

import { formatBookingAddress } from "@/lib/delivery/booking-location";
import { prisma } from "@/lib/prisma";
import { DONE_BOOKING_STATUSES } from "@/lib/provider/booking-status";
import { invoiceRefundState } from "@/lib/provider/invoice-refund";
import type { BookingRow } from "@/lib/provider/provider-data";
import { wallClockToInstant } from "@/lib/scheduling/wall-clock";
import { card } from "@/lib/tools/shared/card";
import { cardText, type CardLanguage } from "@/lib/tools/shared/card-copy";
import { cardWeekday } from "@/lib/tools/shared/card-format";
import type { CardTone, DayCard } from "@/lib/tools/shared/card-payload";

const DONE_STATUSES = DONE_BOOKING_STATUSES;

export type BookingPayStates = {
  /** Paid and nothing refunded. */
  paid: Set<string>;
  /** Paid, then part of the money went back. */
  partlyRefunded: Set<string>;
  /** Paid, then all of it went back. */
  refunded: Set<string>;
};

/**
 * How the job's money stands, for booking ids among `ids` with a paid invoice.
 * Village keeps an invoice "paid" after a refund, so
 * a refunded job read "Done, paid" until this summed the refunds.
 */
export async function loadBookingPayStates(
  tenantId: string,
  ids: string[],
): Promise<BookingPayStates> {
  const states: BookingPayStates = {
    paid: new Set(),
    partlyRefunded: new Set(),
    refunded: new Set(),
  };
  if (ids.length === 0) return states;
  const rows = await prisma.$queryRaw<
    Array<{ booking_id: string; charged_cents: bigint | number; refunded_cents: bigint | number }>
  >(Prisma.sql`
    SELECT i.booking_id::text AS booking_id,
           SUM(i.total_cents + COALESCE(i.tip_cents, 0)) AS charged_cents,
           SUM(COALESCE(i.refunded_cents, 0)) AS refunded_cents
    FROM public.invoices i
    WHERE i.provider_profile_id = ${tenantId}::uuid
      AND i.status = 'paid'
      AND i.booking_id = ANY(${ids}::uuid[])
    GROUP BY i.booking_id
  `);
  for (const row of rows) {
    const state = invoiceRefundState({
      totalCents: Number(row.charged_cents),
      refundedCents: Number(row.refunded_cents),
    });
    const bucket =
      state === "full" ? states.refunded : state === "partial" ? states.partlyRefunded : states.paid;
    bucket.add(row.booking_id);
  }
  return states;
}

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

// Wall-clock digits: read the weekday as UTC. The card's timeZone is only for times.
const dayParts = (wall: Date, language: CardLanguage) => ({
  dateKey: wall.toISOString().slice(0, 10),
  dateLabel: capitalize(cardWeekday(wall, language)),
});

/** The 3A card for one day's bookings (owner view: includes the day's total). */
export function buildDayCard(input: {
  bookings: BookingRow[];
  paidBookingIds: Set<string>;
  /** Paid jobs whose money went back in full; they read Refunded, not paid. */
  refundedBookingIds?: Set<string>;
  /** Paid jobs with part of the money refunded. */
  partlyRefundedBookingIds?: Set<string>;
  /** The provider's "now" as wall-clock digits, picking the day shown. */
  wallNow: Date;
  timezone: string;
  language?: CardLanguage;
}): DayCard | null {
  const { bookings, paidBookingIds, timezone } = input;
  // A refund wins over paid, the same way the chat list cards read it.
  const payState = (id: string): StopPay =>
    input.refundedBookingIds?.has(id)
      ? "refunded"
      : input.partlyRefundedBookingIds?.has(id)
        ? "partly_refunded"
        : paidBookingIds.has(id)
          ? "paid"
          : "unpaid";
  const language = input.language ?? "en";
  const ordered = [...bookings].sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime());
  const nextIndex = ordered.findIndex((b) => !DONE_STATUSES.has(b.status));
  const total = ordered.reduce((sum, b) => sum + (b.quotedAmountCents ?? 0), 0);
  const { dateKey, dateLabel } = dayParts(input.wallNow, language);

  return card("day", {
    dateKey,
    dateLabel,
    timeZone: timezone,
    totalCents: total > 0 ? total : undefined,
    stops: ordered.map((b, index) => {
      const name = [b.customerFirstName, b.customerLastName].filter(Boolean).join(" ").trim();
      const fullAddress = formatBookingAddress(b);
      const isNext = index === nextIndex;
      const status = stopStatus(b, payState(b.id), isNext, language);
      return {
        ref: { entity: "job" as const, id: b.id },
        title: name || b.serviceCategoryName?.trim() || cardText(language, "job"),
        startsAt: wallClockToInstant(b.scheduledAt, timezone).toISOString(),
        service: b.serviceCategoryName?.trim() || undefined,
        addressLine: b.addressLine1?.trim() || undefined,
        ...status,
        next: isNext || undefined,
        directionsAddress: isNext && fullAddress ? fullAddress : undefined,
      };
    }),
    open: { screen: "calendar" },
    quickReply: {
      label: cardText(language, "tomorrowLabel"),
      prompt: cardText(language, "tomorrowPrompt"),
    },
  });
}

type StopPay = "paid" | "partly_refunded" | "refunded" | "unpaid";

function stopStatus(
  booking: BookingRow,
  pay: StopPay,
  isNext: boolean,
  language: CardLanguage,
): { status?: string; statusTone?: CardTone } {
  if (DONE_STATUSES.has(booking.status)) {
    // Money that went back is a fact, not a win: neutral, like the list cards.
    if (pay === "refunded") return { status: cardText(language, "doneRefunded"), statusTone: "neutral" };
    if (pay === "partly_refunded") {
      return { status: cardText(language, "donePartlyRefunded"), statusTone: "neutral" };
    }
    return { status: cardText(language, pay === "paid" ? "doneAndPaid" : "done"), statusTone: "positive" };
  }
  if (booking.status === "in_progress") {
    return { status: cardText(language, "inProgress"), statusTone: "strong" };
  }
  if (isNext) return { status: cardText(language, "upNext"), statusTone: "strong" };
  return {};
}
