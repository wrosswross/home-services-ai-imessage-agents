import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import * as providerData from "@/lib/provider/provider-data";
import type { BookingRow } from "@/lib/provider/provider-data";

export type ExpenseJobSelector =
  | { type: "date_range"; startIso: string; endIso: string }
  | { type: "customers"; names: string[] }
  | { type: "booking_ids"; ids: string[] };

export type ResolveJobSetResult =
  | { ok: true; bookings: BookingRow[] }
  | { ok: false; reason: string; disambiguation?: string };

function bookingCustomerLabel(booking: BookingRow): string {
  return [booking.customerFirstName, booking.customerLastName].filter(Boolean).join(" ").trim()
    || "Unknown";
}

async function bookingsForCustomerProfileIds(
  tenantId: string,
  customerProfileIds: string[],
  rangeStart: Date,
  rangeEnd: Date,
): Promise<BookingRow[]> {
  if (customerProfileIds.length === 0) return [];

  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT b.id
    FROM public.bookings b
    WHERE b.provider_profile_id = ${tenantId}::uuid
      AND b.customer_profile_id = ANY(${customerProfileIds}::uuid[])
      AND b.scheduled_at >= ${rangeStart.toISOString()}::timestamptz
      AND b.scheduled_at <= ${rangeEnd.toISOString()}::timestamptz
      AND b.status NOT IN ('cancelled', 'completed', 'paid_out')
    ORDER BY b.scheduled_at ASC
    LIMIT 50
  `);

  const ids = rows.map((r) => r.id);
  if (ids.length === 0) return [];

  const allInRange = await providerData.getBookingsInRange(tenantId, rangeStart, rangeEnd);
  return allInRange.filter((b) => ids.includes(b.id));
}

async function validateBookingIds(
  tenantId: string,
  ids: string[],
): Promise<BookingRow[]> {
  const uniqueIds = [...new Set(ids)];
  const matched: BookingRow[] = [];

  for (const id of uniqueIds) {
    const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT b.id FROM public.bookings b
      WHERE b.id = ${id}::uuid
        AND b.provider_profile_id = ${tenantId}::uuid
        AND b.status NOT IN ('cancelled', 'completed', 'paid_out')
      LIMIT 1
    `);
    if (rows.length === 0) {
      return [];
    }
  }

  const now = new Date();
  const rangeStart = new Date(now);
  rangeStart.setDate(rangeStart.getDate() - 365);
  const rangeEnd = new Date(now);
  rangeEnd.setDate(rangeEnd.getDate() + 365);

  const inRange = await providerData.getBookingsInRange(tenantId, rangeStart, rangeEnd);
  for (const id of uniqueIds) {
    const booking = inRange.find((b) => b.id === id);
    if (booking) matched.push(booking);
  }

  if (matched.length !== uniqueIds.length) {
    // Fallback direct fetch for bookings outside default window
    for (const id of uniqueIds) {
      if (matched.some((b) => b.id === id)) continue;
      const wideStart = new Date(0);
      const wideEnd = new Date("2099-01-01");
      const wide = await providerData.getBookingsInRange(tenantId, wideStart, wideEnd);
      const found = wide.find((b) => b.id === id);
      if (found) matched.push(found);
    }
  }

  return matched.sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime());
}

/** Resolve which bookings an expense should be split across. */
export async function resolveExpenseJobSet(
  tenantId: string,
  selector: ExpenseJobSelector,
): Promise<ResolveJobSetResult> {
  if (selector.type === "date_range") {
    const rangeStart = new Date(selector.startIso);
    const rangeEnd = new Date(selector.endIso);
    if (Number.isNaN(rangeStart.getTime()) || Number.isNaN(rangeEnd.getTime())) {
      return { ok: false, reason: "invalid_date_range" };
    }
    const bookings = await providerData.getBookingsInRange(tenantId, rangeStart, rangeEnd);
    return { ok: true, bookings };
  }

  if (selector.type === "booking_ids") {
    if (selector.ids.length === 0) {
      return { ok: false, reason: "no_booking_ids" };
    }
    const bookings = await validateBookingIds(tenantId, selector.ids);
    if (bookings.length !== selector.ids.length) {
      return { ok: false, reason: "invalid_booking_ids" };
    }
    return { ok: true, bookings };
  }

  const customerProfileIds: string[] = [];

  for (const rawName of selector.names) {
    const name = rawName.trim();
    if (!name) continue;

    const matches = await providerData.lookupCustomer(tenantId, { name });
    if (matches.length === 0) {
      return {
        ok: false,
        reason: "customer_not_found",
        disambiguation: `No customer found matching "${name}". Which customer did you mean?`,
      };
    }
    if (matches.length > 1) {
      const list = matches
        .map((m, i) => {
          const label = [m.firstName, m.lastName].filter(Boolean).join(" ") || "Unknown";
          return `${i + 1}. ${label}`;
        })
        .join("\n");
      return {
        ok: false,
        reason: "ambiguous_customer",
        disambiguation: `"${name}" matches multiple customers:\n${list}\nWhich one?`,
      };
    }
    const cpId = matches[0]!.customerProfileId;
    if (!cpId) {
      return {
        ok: false,
        reason: "customer_not_linked",
        disambiguation: `Customer "${name}" is not fully set up in the system yet.`,
      };
    }
    customerProfileIds.push(cpId);
  }

  const now = new Date();
  const rangeStart = new Date(now);
  rangeStart.setDate(rangeStart.getDate() - 7);
  const rangeEnd = new Date(now);
  rangeEnd.setDate(rangeEnd.getDate() + 60);

  const bookings = await bookingsForCustomerProfileIds(
    tenantId,
    customerProfileIds,
    rangeStart,
    rangeEnd,
  );

  if (bookings.length === 0) {
    return {
      ok: false,
      reason: "no_bookings_for_customers",
      disambiguation:
        "No upcoming jobs found for those customers. Try a date range or different names.",
    };
  }

  return { ok: true, bookings };
}

export function formatJobSetPreview(bookings: BookingRow[]): string {
  return bookings
    .map((b) => bookingCustomerLabel(b))
    .join(", ");
}

export function splitAmountEven(amountCents: number, count: number): number[] {
  if (count <= 0) return [];
  const base = Math.floor(amountCents / count);
  const remainder = amountCents - base * count;
  const parts = Array.from({ length: count }, () => base);
  if (remainder > 0) {
    parts[0] = (parts[0] ?? 0) + remainder;
  }
  return parts;
}

export function splitAmountWeighted(
  amountCents: number,
  weights: number[],
): number[] {
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  if (totalWeight <= 0) return splitAmountEven(amountCents, weights.length);

  const raw = weights.map((w) => (amountCents * w) / totalWeight);
  const floored = raw.map((v) => Math.floor(v));
  const assigned = floored.reduce((sum, v) => sum + v, 0);
  let remainder = amountCents - assigned;

  const order = raw
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac);

  for (const { i } of order) {
    if (remainder <= 0) break;
    floored[i] = (floored[i] ?? 0) + 1;
    remainder -= 1;
  }

  return floored;
}
