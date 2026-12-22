// Customer summary chat card:
// "N active, N new this month", then up to 4 customers worth a check-in.
//
// Needs attention, in this order:
//   1. Overdue for their usual interval: no visit in more than twice their
//      typical gap between visits (6 weeks minimum), and nothing booked.
//   2. An unpaid balance (sent, viewed or overdue invoices).
//   3. New, with their first visit coming up.
//
// Read-only; every query filters by provider_profile_id. Booking times are
// wall-clock digits in UTC fields, so they compare with the wall-clock "now".

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { card } from "@/lib/tools/shared/card";
import type { ListCard } from "@/lib/tools/shared/card-payload";
import { localeTagForLanguage } from "@/lib/locale/types";
import { cardText, type CardLanguage } from "@/lib/tools/shared/card-copy";
import { cardMoney, daysFrom } from "@/lib/tools/shared/card-format";

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_OVERDUE_DAYS = 42;
const ACTIVE_WINDOW_DAYS = 90;
/** Rows the card shows; the rest are behind "See all". */
export const CHECK_IN_ROWS = 4;

/** Booking statuses that never count as a visit. */
const NOT_A_VISIT = ["cancelled", "quote"];
const OWED_INVOICE_STATUSES = ["sent", "viewed", "overdue"];

export type CustomerVisits = {
  /** CRM customer id when known (the dossier's key), else profile id. */
  id: string;
  name: string;
  /** Past visits, oldest first. */
  visits: Date[];
  nextVisitAt: Date | null;
  firstSeenAt: Date;
};

export type CustomerOwed = { id: string; name: string; owedCents: number };

export type CheckInReason =
  | { kind: "overdue"; weeks: number; daysSince: number }
  | { kind: "owes"; cents: number }
  | { kind: "new"; firstVisitAt: Date };

export type CheckIn = { id: string; name: string; reason: CheckInReason };

export type CustomerSummary = {
  activeCount: number;
  newThisMonth: number;
  checkIns: CheckIn[];
};

type VisitRow = {
  customer_key: string;
  name: string | null;
  visits: Date[] | null;
  next_visit_at: Date | null;
  first_seen_at: Date;
};

type OwedRow = { customer_key: string; name: string | null; owed_cents: bigint | number };

/** Load each customer's visits and balances for the summary. */
export async function loadCustomerSummaryInput(
  tenantId: string,
  wallNow: Date,
): Promise<{ customers: CustomerVisits[]; owed: CustomerOwed[] }> {
  const nowStr = wallNow.toISOString();
  // One person can be a CRM row on some records and only a profile on others.
  // Any booking or invoice that carries both ids links them, so every record
  // keys to the CRM id when one is known and the person is listed once.
  const links = Prisma.sql`
    WITH links AS (
      SELECT DISTINCT ON (customer_profile_id) customer_profile_id, customer_id
      FROM (
        SELECT b.customer_profile_id, b.customer_id FROM public.bookings b
        WHERE b.provider_profile_id = ${tenantId}::uuid
          AND b.customer_profile_id IS NOT NULL AND b.customer_id IS NOT NULL
        UNION ALL
        SELECT i.customer_profile_id, i.customer_id FROM public.invoices i
        WHERE i.provider_profile_id = ${tenantId}::uuid
          AND i.customer_profile_id IS NOT NULL AND i.customer_id IS NOT NULL
      ) pairs
      ORDER BY customer_profile_id, customer_id
    )
  `;
  const [visitRows, owedRows] = await Promise.all([
    prisma.$queryRaw<VisitRow[]>(Prisma.sql`
      ${links}
      SELECT
        COALESCE(b.customer_id, l.customer_id, b.customer_profile_id)::text AS customer_key,
        MAX(COALESCE(
          c.name,
          NULLIF(TRIM(CONCAT(u.first_name, ' ', u.last_name)), ''),
          b.customer_name
        )) AS name,
        ARRAY_AGG(b.scheduled_at ORDER BY b.scheduled_at)
          FILTER (WHERE b.scheduled_at < ${nowStr}::timestamptz) AS visits,
        MIN(b.scheduled_at) FILTER (WHERE b.scheduled_at >= ${nowStr}::timestamptz) AS next_visit_at,
        MIN(b.scheduled_at) AS first_seen_at
      FROM public.bookings b
      LEFT JOIN public.customers c
        ON c.id = b.customer_id AND c.provider_profile_id = ${tenantId}::uuid
      LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
      LEFT JOIN public.users u ON u.id = cp.user_id
      LEFT JOIN links l ON l.customer_profile_id = b.customer_profile_id
      WHERE b.provider_profile_id = ${tenantId}::uuid
        AND b.status::text <> ALL(${NOT_A_VISIT}::text[])
        AND (b.customer_id IS NOT NULL OR b.customer_profile_id IS NOT NULL)
      GROUP BY 1
    `),
    prisma.$queryRaw<OwedRow[]>(Prisma.sql`
      ${links}
      SELECT
        COALESCE(i.customer_id, l.customer_id, i.customer_profile_id)::text AS customer_key,
        MAX(i.customer_name) AS name,
        SUM(i.total_cents) AS owed_cents
      FROM public.invoices i
      LEFT JOIN links l ON l.customer_profile_id = i.customer_profile_id
      WHERE i.provider_profile_id = ${tenantId}::uuid
        AND i.status::text = ANY(${OWED_INVOICE_STATUSES}::text[])
        AND (i.customer_id IS NOT NULL OR i.customer_profile_id IS NOT NULL)
      GROUP BY 1
      HAVING SUM(i.total_cents) > 0
    `),
  ]);

  return {
    customers: visitRows.map((r) => ({
      id: r.customer_key,
      name: r.name?.trim() || "Customer",
      visits: (r.visits ?? []).map((d) => new Date(d)),
      nextVisitAt: r.next_visit_at ? new Date(r.next_visit_at) : null,
      firstSeenAt: new Date(r.first_seen_at),
    })),
    owed: owedRows.map((r) => ({
      id: r.customer_key,
      name: r.name?.trim() || "Customer",
      owedCents: Number(r.owed_cents),
    })),
  };
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/** Days since the last visit when that is past this customer's usual rhythm, else null. */
export function overdueDays(customer: CustomerVisits, wallNow: Date): number | null {
  if (customer.nextVisitAt || customer.visits.length < 2) return null;
  const gaps: number[] = [];
  for (let i = 1; i < customer.visits.length; i += 1) {
    gaps.push((customer.visits[i]!.getTime() - customer.visits[i - 1]!.getTime()) / DAY_MS);
  }
  const typical = median(gaps.filter((gap) => gap >= 1));
  if (!Number.isFinite(typical)) return null;
  const since = (wallNow.getTime() - customer.visits[customer.visits.length - 1]!.getTime()) / DAY_MS;
  return since > Math.max(2 * typical, MIN_OVERDUE_DAYS) ? since : null;
}

/** Counts and the ranked check-in list. Pure, so the ranking is unit-tested. */
export function summarizeCustomers(
  customers: CustomerVisits[],
  owed: CustomerOwed[],
  wallNow: Date,
): CustomerSummary {
  const activeSince = wallNow.getTime() - ACTIVE_WINDOW_DAYS * DAY_MS;
  const monthStart = Date.UTC(wallNow.getUTCFullYear(), wallNow.getUTCMonth(), 1);

  const activeCount = customers.filter(
    (c) => c.nextVisitAt || c.visits.some((v) => v.getTime() >= activeSince),
  ).length;
  const newThisMonth = customers.filter((c) => c.firstSeenAt.getTime() >= monthStart).length;

  const overdue: CheckIn[] = [];
  const fresh: CheckIn[] = [];
  for (const customer of customers) {
    const days = overdueDays(customer, wallNow);
    if (days !== null) {
      overdue.push({
        id: customer.id,
        name: customer.name,
        reason: { kind: "overdue", weeks: Math.floor(days / 7), daysSince: days },
      });
    } else if (customer.visits.length === 0 && customer.nextVisitAt) {
      fresh.push({
        id: customer.id,
        name: customer.name,
        reason: { kind: "new", firstVisitAt: customer.nextVisitAt },
      });
    }
  }

  const owedById = new Map<string, CustomerOwed>();
  for (const o of owed) {
    const prior = owedById.get(o.id);
    owedById.set(o.id, prior ? { ...prior, owedCents: prior.owedCents + o.owedCents } : o);
  }
  const listed = new Set(overdue.map((c) => c.id));
  const owing: CheckIn[] = [...owedById.values()]
    .filter((o) => !listed.has(o.id))
    .map((o) => ({ id: o.id, name: o.name, reason: { kind: "owes" as const, cents: o.owedCents } }));

  const byKey = <T>(key: (c: CheckIn) => T, desc: boolean) => (a: CheckIn, b: CheckIn) => {
    const [x, y] = [key(a), key(b)];
    if (x === y) return 0;
    return (x < y ? -1 : 1) * (desc ? -1 : 1);
  };
  overdue.sort(byKey((c) => (c.reason.kind === "overdue" ? c.reason.daysSince : 0), true));
  owing.sort(byKey((c) => (c.reason.kind === "owes" ? c.reason.cents : 0), true));
  fresh.sort(
    byKey((c) => (c.reason.kind === "new" ? c.reason.firstVisitAt.getTime() : 0), false),
  );

  // One row per person, whatever reasons they have; the first reason wins.
  const seen = new Set<string>();
  const checkIns = [...overdue, ...owing, ...fresh].filter((c) => {
    if (seen.has(c.id)) return false;
    seen.add(c.id);
    return true;
  });
  return { activeCount, newThisMonth, checkIns };
}

/** "Friday" within the week ahead, "today"/"tomorrow", else "Dec 12", in the owner's language. */
function firstVisitDay(wall: Date, wallNow: Date, language: CardLanguage): string {
  const diff = daysFrom(wall, wallNow);
  if (diff <= 0) return cardText(language, "today").toLocaleLowerCase();
  if (diff === 1) return cardText(language, "tomorrow").toLocaleLowerCase();
  const options: Intl.DateTimeFormatOptions =
    diff < 7
      ? { weekday: "long", timeZone: "UTC" }
      : { month: "short", day: "numeric", timeZone: "UTC" };
  return wall.toLocaleDateString(localeTagForLanguage(language), options);
}

/** The reason text and its tone for one row. */
export function checkInStatus(
  reason: CheckInReason,
  wallNow: Date,
  language: CardLanguage = "en",
): { status: string; statusTone: "negative" | "neutral" | "positive" } {
  if (reason.kind === "overdue") {
    return { status: cardText(language, "noVisitIn", { n: reason.weeks }), statusTone: "negative" };
  }
  if (reason.kind === "owes") {
    return { status: cardText(language, "owes", { amount: cardMoney(reason.cents) }), statusTone: "neutral" };
  }
  return {
    status: cardText(language, "newFirstVisit", {
      day: firstVisitDay(reason.firstVisitAt, wallNow, language),
    }),
    statusTone: "positive",
  };
}

/** The 2B list card. */
export function buildCustomerSummaryCard(
  summary: CustomerSummary,
  wallNow: Date,
  language: CardLanguage = "en",
): ListCard | null {
  const rows = summary.checkIns.slice(0, CHECK_IN_ROWS).map((checkIn) => ({
    ref: { entity: "customer" as const, id: checkIn.id },
    title: checkIn.name,
    ...checkInStatus(checkIn.reason, wallNow, language),
  }));
  const anyone = summary.checkIns.length > 0;
  return card("list", {
    entity: "customer",
    title: cardText(language, "customersHeadline", {
      active: summary.activeCount,
      fresh: summary.newThisMonth,
    }),
    subtitle: cardText(language, anyone ? "worthCheckIn" : "noCheckIns"),
    rows,
    totalCount: summary.checkIns.length,
    seeAll: { screen: "customers" },
    open: { screen: "customers" },
    quickReply: anyone
      ? {
          label: cardText(language, "draftCheckInsLabel").slice(0, 40),
          prompt: cardText(language, "draftCheckInsPrompt"),
        }
      : undefined,
  });
}
