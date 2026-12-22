// digest-data.ts - Shared queries for daily, weekly, and monthly digest emails.
//
// SAFETY RULE: every function accepts tenantId first and filters all queries
// by provider_profile_id. No cross-tenant leakage possible.
//
// public.* queries use $queryRaw with tagged templates.
// comms.* queries use Prisma ORM (we own that schema).

import { Prisma, type ConversationMode } from "@prisma/client";
import {
  countsForOwner,
  loadClassifiedNeedsYouTasks,
} from "@/lib/inbox/needs-you-freshness";
import { prisma } from "@/lib/prisma";
import {
  getProviderTimezone,
  startOfDayInTimezone,
} from "@/lib/scheduling/timezone";
import { wallClockTodayWindow } from "@/lib/scheduling/wall-clock";

const CUSTOMER_THREAD_MODES: ConversationMode[] = ["homeowner_dm", "customer_group"];

// ─── Types ────────────────────────────────────────────────────────────────────

export type DailyDigestData = {
  todaysJobs: Array<{
    scheduledAt: Date;
    serviceName: string | null;
    customerName: string;
    address: string;
    status: string;
  }>;
  pendingQuotes: Array<{
    customerName: string;
    totalCents: number;
    sentAt: Date;
    daysSinceSent: number;
  }>;
  overdueInvoices: Array<{
    invoiceNumber: string;
    customerName: string;
    totalCents: number;
    daysSinceSent: number;
  }>;
  /** Customer-facing inbound only (homeowner_dm / customer_group). */
  newMessageCount: number;
  /** Up to 3 newest customer inbound previews for the digest body. */
  newMessagePreviews: Array<{
    customerName: string;
    bodyPreview: string;
    channel: string;
  }>;
  // Bookings after end-of-today through +7 days (provider timezone). Used with
  // an empty today to decide whether to coach on filling the schedule.
  upcomingJobsCount: number;
  // All-time completed jobs. Lets the copy tell a brand-new provider (0) apart
  // from an established one having a quiet day, so the empty-state can coach
  // the former toward their first booking instead of saying "all clear".
  lifetimeJobsCompleted: number;
  // Public storefront/booking link to share, or null if the provider has no slug.
  bookingUrl: string | null;
  /** Open Needs You tasks for the morning brief (max 5). */
  needsYouItems?: Array<{ title: string; ageDays: number }>;
};

export type RebookCandidate = {
  firstName: string;
  weeksSince: number;
};

export type WeeklyDigestData = {
  jobsCompleted: number;
  revenueCents: number;
  newCustomers: number;
  quotesSent: number;
  quotesAccepted: number;
  upcomingJobsCount: number;
  upcomingRevenueCents: number;
  // See DailyDigestData.lifetimeJobsCompleted - drives the empty-week coaching.
  lifetimeJobsCompleted: number;
  bookingUrl: string | null;
  /** Active service offerings or custom menu items. */
  hasServiceMenu: boolean;
  /** Past customers whose last completed job is older than 21 days (max 3). */
  rebookCandidates: RebookCandidate[];
};

export type MonthlyDigestData = {
  currentMonth: {
    revenueCents: number;
    jobsCompleted: number;
    newCustomers: number;
    quotesSent: number;
    quotesAccepted: number;
    avgJobValueCents: number;
  };
  priorMonth: {
    revenueCents: number;
    jobsCompleted: number;
  };
  topCustomers: Array<{
    name: string;
    revenueCents: number;
  }>;
  aiUsage: {
    messagesHandled: number;
    totalCostMicros: bigint;
  };
};

// ─── Daily Digest ─────────────────────────────────────────────────────────────

export async function getDailyDigestData(
  tenantId: string,
  now: Date,
): Promise<DailyDigestData> {
  // Two kinds of "today" bound, because the columns differ:
  // - Job slots (bookings.scheduled_at) are wall-clock UTC digits, so today's
  //   jobs are the provider's local date from 00:00Z to the next 00:00Z. The
  //   zone only picks the date; shifting the window by the offset put a 6am
  //   Pacific job on the previous day.
  // - quotes.sent_at / invoices.sent_at are real instants, so their cutoff
  //   stays the real instant of the provider's local midnight.
  const timezone = await getProviderTimezone(tenantId);
  const { dayStart, dayEnd } = wallClockTodayWindow(now, timezone);
  const dayStartStr = dayStart.toISOString();
  const dayEndStr = dayEnd.toISOString();
  const localMidnightInstantStr = startOfDayInTimezone(now, timezone).toISOString();

  // Upcoming window: after today through +7 calendar days (wall-clock).
  const upcomingEnd = new Date(dayEnd.getTime() + 7 * 86_400_000);
  const upcomingEndStr = upcomingEnd.toISOString();

  // Yesterday for new-message count
  const yesterday = new Date(now);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const yesterdayStr = yesterday.toISOString();

  const [
    todaysJobs,
    pendingQuotes,
    overdueInvoices,
    customerMessages,
    upcoming,
    lifetimeJobsCompleted,
    bookingUrl,
    needsYouItems,
  ] = await Promise.all([
    fetchTodaysJobs(tenantId, dayStartStr, dayEndStr),
    fetchPendingQuotes(tenantId, localMidnightInstantStr),
    fetchOverdueInvoices(tenantId, localMidnightInstantStr),
    fetchCustomerInboundMessages(tenantId, yesterdayStr),
    fetchUpcoming(tenantId, dayEndStr, upcomingEndStr),
    fetchLifetimeJobsCompleted(tenantId),
    fetchBookingUrl(tenantId),
    fetchOpenNeedsYouItems(tenantId, now),
  ]);

  return {
    todaysJobs,
    pendingQuotes,
    overdueInvoices,
    newMessageCount: customerMessages.count,
    newMessagePreviews: customerMessages.previews,
    upcomingJobsCount: upcoming.count,
    lifetimeJobsCompleted,
    bookingUrl,
    needsYouItems,
  };
}

async function fetchOpenNeedsYouItems(
  tenantId: string,
  now: Date,
): Promise<NonNullable<DailyDigestData["needsYouItems"]>> {
  // Same rule as every Needs You count: stale items and test leads stay out
  // of the owner's daily text (task-freshness.ts).
  const tasks = await loadClassifiedNeedsYouTasks(tenantId, now);
  const rows = tasks
    .filter((task) => task.status === "open" && countsForOwner(task))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .slice(0, 5);
  return rows.map((row) => ({
    title: row.title,
    ageDays: Math.max(
      0,
      Math.round((now.getTime() - row.createdAt.getTime()) / 86_400_000),
    ),
  }));
}

async function fetchTodaysJobs(
  tenantId: string,
  dayStartStr: string,
  dayEndStr: string,
): Promise<DailyDigestData["todaysJobs"]> {
  type RawRow = {
    scheduled_at: Date;
    service_name: string | null;
    customer_first_name: string | null;
    customer_last_name: string | null;
    address_line_1: string;
    city: string;
    state: string;
    status: string;
  };

  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    SELECT
      b.scheduled_at,
      sc.name AS service_name,
      u.first_name AS customer_first_name,
      u.last_name AS customer_last_name,
      b.address_line_1,
      b.city,
      b.state,
      b.status
    FROM public.bookings b
    LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
    LEFT JOIN public.users u ON u.id = cp.user_id
    LEFT JOIN public.service_offerings so ON so.id = b.service_offering_id
    LEFT JOIN public.service_categories sc ON sc.id = so.service_category_id
    WHERE b.provider_profile_id = ${tenantId}::uuid
      AND b.scheduled_at >= ${dayStartStr}::timestamptz
      AND b.scheduled_at < ${dayEndStr}::timestamptz
      AND b.status NOT IN ('cancelled')
    ORDER BY b.scheduled_at ASC
    LIMIT 20
  `);

  return rows.map((r) => ({
    scheduledAt: new Date(r.scheduled_at),
    serviceName: r.service_name,
    customerName: formatName(r.customer_first_name, r.customer_last_name),
    address: `${r.address_line_1}, ${r.city}, ${r.state}`,
    status: r.status,
  }));
}

async function fetchPendingQuotes(
  tenantId: string,
  nowStr: string,
): Promise<DailyDigestData["pendingQuotes"]> {
  type RawRow = {
    customer_name: string;
    total_cents: number;
    sent_at: Date;
    days_since_sent: number;
  };

  // Quotes sent > 24h ago that haven't been accepted or declined
  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    SELECT
      q.customer_name,
      q.total_cents,
      q.sent_at,
      EXTRACT(DAY FROM (${nowStr}::timestamptz - q.sent_at))::int AS days_since_sent
    FROM public.quotes q
    WHERE q.provider_profile_id = ${tenantId}::uuid
      AND q.status IN ('sent', 'viewed')
      AND q.sent_at < (${nowStr}::timestamptz - INTERVAL '24 hours')
    ORDER BY q.sent_at ASC
    LIMIT 10
  `);

  return rows.map((r) => ({
    customerName: r.customer_name,
    totalCents: Number(r.total_cents),
    sentAt: new Date(r.sent_at),
    daysSinceSent: Number(r.days_since_sent),
  }));
}

async function fetchOverdueInvoices(
  tenantId: string,
  nowStr: string,
): Promise<DailyDigestData["overdueInvoices"]> {
  type RawRow = {
    invoice_number: string;
    customer_name: string;
    total_cents: number;
    days_since_sent: number;
  };

  // Invoices unpaid and sent > 7 days ago
  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    SELECT
      i.invoice_number,
      i.customer_name,
      i.total_cents,
      EXTRACT(DAY FROM (${nowStr}::timestamptz - i.sent_at))::int AS days_since_sent
    FROM public.invoices i
    WHERE i.provider_profile_id = ${tenantId}::uuid
      AND i.status NOT IN ('paid', 'cancelled', 'draft')
      AND i.sent_at < (${nowStr}::timestamptz - INTERVAL '7 days')
    ORDER BY i.sent_at ASC
    LIMIT 10
  `);

  return rows.map((r) => ({
    invoiceNumber: r.invoice_number,
    customerName: r.customer_name,
    totalCents: Number(r.total_cents),
    daysSinceSent: Number(r.days_since_sent),
  }));
}

async function fetchCustomerInboundMessages(
  tenantId: string,
  sinceStr: string,
): Promise<{
  count: number;
  previews: DailyDigestData["newMessagePreviews"];
}> {
  // Only customer-facing threads - never count the provider's own DMs to Village.
  const where = {
    direction: "inbound" as const,
    createdAt: { gte: new Date(sinceStr) },
    conversation: {
      tenantId,
      mode: { in: CUSTOMER_THREAD_MODES },
    },
  };

  const [count, rows] = await Promise.all([
    prisma.message.count({ where }),
    prisma.message.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 3,
      select: {
        body: true,
        bodyText: true,
        channel: true,
        authorActor: {
          select: { firstName: true, lastName: true, email: true, phoneE164: true },
        },
      },
    }),
  ]);

  const previews = rows.map((row) => {
    const author = row.authorActor;
    const nameFromParts = [author?.firstName, author?.lastName]
      .filter(Boolean)
      .join(" ")
      .trim();
    const customerName =
      nameFromParts ||
      author?.email ||
      author?.phoneE164 ||
      "Customer";
    const raw = (row.bodyText ?? row.body ?? "").replace(/\s+/g, " ").trim();
    const bodyPreview =
      raw.length > 120 ? `${raw.slice(0, 117).trimEnd()}...` : raw || "(no text)";
    return {
      customerName,
      bodyPreview,
      channel: row.channel,
    };
  });

  return { count, previews };
}

// ─── Weekly Digest ────────────────────────────────────────────────────────────

export async function getWeeklyDigestData(
  tenantId: string,
  weekStart: Date,
  weekEnd: Date,
): Promise<WeeklyDigestData> {
  const weekStartStr = weekStart.toISOString();
  const weekEndStr = weekEnd.toISOString();

  // Next week bounds for "upcoming" section
  const nextWeekEnd = new Date(weekEnd);
  nextWeekEnd.setUTCDate(nextWeekEnd.getUTCDate() + 7);
  const nextWeekEndStr = nextWeekEnd.toISOString();

  const [
    jobsCompleted,
    revenueCents,
    newCustomers,
    quotesSent,
    quotesAccepted,
    upcoming,
    lifetimeJobsCompleted,
    bookingUrl,
    hasServiceMenu,
    rebookCandidates,
  ] = await Promise.all([
    fetchJobsCompletedCount(tenantId, weekStartStr, weekEndStr),
    fetchRevenueCents(tenantId, weekStartStr, weekEndStr),
    fetchNewCustomersCount(tenantId, weekStartStr, weekEndStr),
    fetchQuotesCount(tenantId, weekStartStr, weekEndStr, "sent"),
    fetchQuotesCount(tenantId, weekStartStr, weekEndStr, "accepted"),
    fetchUpcoming(tenantId, weekEndStr, nextWeekEndStr),
    fetchLifetimeJobsCompleted(tenantId),
    fetchBookingUrl(tenantId),
    fetchHasServiceMenu(tenantId),
    fetchRebookCandidates(tenantId, weekEnd),
  ]);

  return {
    jobsCompleted,
    revenueCents,
    newCustomers,
    quotesSent,
    quotesAccepted,
    upcomingJobsCount: upcoming.count,
    upcomingRevenueCents: upcoming.revenueCents,
    lifetimeJobsCompleted,
    bookingUrl,
    hasServiceMenu,
    rebookCandidates,
  };
}

async function fetchJobsCompletedCount(
  tenantId: string,
  startStr: string,
  endStr: string,
): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
    SELECT COUNT(*)::int AS count
    FROM public.bookings
    WHERE provider_profile_id = ${tenantId}::uuid
      AND status = 'completed'
      AND completed_at >= ${startStr}::timestamptz
      AND completed_at < ${endStr}::timestamptz
  `);
  return Number(rows[0]?.count ?? 0);
}

async function fetchRevenueCents(
  tenantId: string,
  startStr: string,
  endStr: string,
): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ total: number }>>(Prisma.sql`
    SELECT COALESCE(SUM(total_cents - refunded_cents), 0)::int AS total
    FROM public.invoices
    WHERE provider_profile_id = ${tenantId}::uuid
      AND status = 'paid'
      AND paid_at >= ${startStr}::timestamptz
      AND paid_at < ${endStr}::timestamptz
  `);
  return Number(rows[0]?.total ?? 0);
}

async function fetchNewCustomersCount(
  tenantId: string,
  startStr: string,
  endStr: string,
): Promise<number> {
  // Customers whose first-ever booking with this provider was created in range
  const rows = await prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
    SELECT COUNT(DISTINCT b.customer_profile_id)::int AS count
    FROM public.bookings b
    WHERE b.provider_profile_id = ${tenantId}::uuid
      AND b.created_at >= ${startStr}::timestamptz
      AND b.created_at < ${endStr}::timestamptz
      AND NOT EXISTS (
        SELECT 1 FROM public.bookings b2
        WHERE b2.provider_profile_id = ${tenantId}::uuid
          AND b2.customer_profile_id = b.customer_profile_id
          AND b2.created_at < ${startStr}::timestamptz
      )
  `);
  return Number(rows[0]?.count ?? 0);
}

async function fetchQuotesCount(
  tenantId: string,
  startStr: string,
  endStr: string,
  statusMatch: "sent" | "accepted",
): Promise<number> {
  // "sent" counts all quotes created in range; "accepted" counts those that were accepted
  const dateColumn = statusMatch === "sent" ? "created_at" : "responded_at";
  const statusFilter =
    statusMatch === "sent"
      ? Prisma.sql`AND q.status IN ('sent', 'viewed', 'accepted', 'declined', 'expired')`
      : Prisma.sql`AND q.status = 'accepted'`;

  const rows = await prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
    SELECT COUNT(*)::int AS count
    FROM public.quotes q
    WHERE q.provider_profile_id = ${tenantId}::uuid
      AND q.${Prisma.raw(dateColumn)} >= ${startStr}::timestamptz
      AND q.${Prisma.raw(dateColumn)} < ${endStr}::timestamptz
      ${statusFilter}
  `);
  return Number(rows[0]?.count ?? 0);
}

async function fetchUpcoming(
  tenantId: string,
  startStr: string,
  endStr: string,
): Promise<{ count: number; revenueCents: number }> {
  const rows = await prisma.$queryRaw<
    Array<{ count: number; revenue: number }>
  >(Prisma.sql`
    SELECT
      COUNT(*)::int AS count,
      COALESCE(SUM(quoted_amount_cents), 0)::int AS revenue
    FROM public.bookings
    WHERE provider_profile_id = ${tenantId}::uuid
      AND scheduled_at >= ${startStr}::timestamptz
      AND scheduled_at < ${endStr}::timestamptz
      AND status NOT IN ('cancelled', 'completed', 'paid_out')
  `);
  return {
    count: Number(rows[0]?.count ?? 0),
    revenueCents: Number(rows[0]?.revenue ?? 0),
  };
}

// ─── Monthly Digest ───────────────────────────────────────────────────────────

export async function getMonthlyDigestData(
  tenantId: string,
  monthStart: Date,
  monthEnd: Date,
  priorMonthStart: Date,
  priorMonthEnd: Date,
): Promise<MonthlyDigestData> {
  const monthStartStr = monthStart.toISOString();
  const monthEndStr = monthEnd.toISOString();
  const priorStartStr = priorMonthStart.toISOString();
  const priorEndStr = priorMonthEnd.toISOString();

  const [
    currentRevenue,
    currentJobs,
    currentNewCustomers,
    currentQuotesSent,
    currentQuotesAccepted,
    priorRevenue,
    priorJobs,
    topCustomers,
    aiUsage,
  ] = await Promise.all([
    fetchRevenueCents(tenantId, monthStartStr, monthEndStr),
    fetchJobsCompletedCount(tenantId, monthStartStr, monthEndStr),
    fetchNewCustomersCount(tenantId, monthStartStr, monthEndStr),
    fetchQuotesCount(tenantId, monthStartStr, monthEndStr, "sent"),
    fetchQuotesCount(tenantId, monthStartStr, monthEndStr, "accepted"),
    fetchRevenueCents(tenantId, priorStartStr, priorEndStr),
    fetchJobsCompletedCount(tenantId, priorStartStr, priorEndStr),
    fetchTopCustomers(tenantId, monthStartStr, monthEndStr),
    fetchAiUsage(tenantId, monthStartStr, monthEndStr),
  ]);

  const avgJobValueCents =
    currentJobs > 0 ? Math.round(currentRevenue / currentJobs) : 0;

  return {
    currentMonth: {
      revenueCents: currentRevenue,
      jobsCompleted: currentJobs,
      newCustomers: currentNewCustomers,
      quotesSent: currentQuotesSent,
      quotesAccepted: currentQuotesAccepted,
      avgJobValueCents,
    },
    priorMonth: {
      revenueCents: priorRevenue,
      jobsCompleted: priorJobs,
    },
    topCustomers,
    aiUsage,
  };
}

async function fetchTopCustomers(
  tenantId: string,
  startStr: string,
  endStr: string,
): Promise<MonthlyDigestData["topCustomers"]> {
  type RawRow = {
    customer_name: string;
    revenue_cents: number;
  };

  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    SELECT
      i.customer_name,
      SUM(i.total_cents - i.refunded_cents)::int AS revenue_cents
    FROM public.invoices i
    WHERE i.provider_profile_id = ${tenantId}::uuid
      AND i.status = 'paid'
      AND i.paid_at >= ${startStr}::timestamptz
      AND i.paid_at < ${endStr}::timestamptz
    GROUP BY i.customer_name
    ORDER BY revenue_cents DESC
    LIMIT 3
  `);

  return rows.map((r) => ({
    name: r.customer_name,
    revenueCents: Number(r.revenue_cents),
  }));
}

async function fetchAiUsage(
  tenantId: string,
  startStr: string,
  endStr: string,
): Promise<MonthlyDigestData["aiUsage"]> {
  // comms.usage_ledger is our schema, use Prisma ORM
  const agg = await prisma.usageLedger.aggregate({
    where: {
      tenantId,
      createdAt: { gte: new Date(startStr), lt: new Date(endStr) },
    },
    _count: { id: true },
    _sum: { costMicroDollars: true },
  });

  return {
    messagesHandled: agg._count.id,
    totalCostMicros: agg._sum.costMicroDollars ?? BigInt(0),
  };
}

// ─── Shared activity / identity helpers ──────────────────────────────────────

// Public storefront base. The messaging side is a separate deployment, so we can't
// reuse the records side's design tokens; this is the canonical customer-facing host.
const STOREFRONT_BASE_URL = "https://village.example.com";

/** All-time completed bookings for the provider (0 = never booked a job). */
async function fetchLifetimeJobsCompleted(tenantId: string): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
    SELECT COUNT(*)::int AS count
    FROM public.bookings
    WHERE provider_profile_id = ${tenantId}::uuid
      AND status = 'completed'
  `);
  return Number(rows[0]?.count ?? 0);
}

/** Shareable public booking link (storefront), or null when no slug is set. */
async function fetchBookingUrl(tenantId: string): Promise<string | null> {
  const rows = await prisma.$queryRaw<Array<{ slug: string | null }>>(Prisma.sql`
    SELECT slug
    FROM public.provider_profiles
    WHERE id = ${tenantId}::uuid
    LIMIT 1
  `);
  const slug = rows[0]?.slug;
  return slug ? `${STOREFRONT_BASE_URL}/s/${slug}` : null;
}

/** True when the provider has at least one active offering or custom service. */
async function fetchHasServiceMenu(tenantId: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
    SELECT (
      (SELECT COUNT(*) FROM public.service_offerings
        WHERE provider_profile_id = ${tenantId}::uuid AND is_active = true) +
      (SELECT COUNT(*) FROM public.provider_services
        WHERE provider_profile_id = ${tenantId}::uuid AND is_active = true)
    )::int AS count
  `);
  return Number(rows[0]?.count ?? 0) > 0;
}

const REBOOK_MIN_DAYS = 21;

/**
 * Customers whose most recent completed job is older than 21 days.
 * Used for a single weekly rebook play instead of generic "text past customers."
 */
async function fetchRebookCandidates(
  tenantId: string,
  asOf: Date,
): Promise<RebookCandidate[]> {
  const asOfStr = asOf.toISOString();
  type RawRow = {
    first_name: string | null;
    last_name: string | null;
    last_completed_at: Date;
  };

  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    SELECT first_name, last_name, last_completed_at
    FROM (
      SELECT DISTINCT ON (u.id)
        u.first_name,
        u.last_name,
        b.completed_at AS last_completed_at
      FROM public.bookings b
      JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
      JOIN public.users u ON u.id = cp.user_id
      WHERE b.provider_profile_id = ${tenantId}::uuid
        AND b.status IN ('completed', 'paid_out')
        AND b.completed_at IS NOT NULL
      ORDER BY u.id, b.completed_at DESC
    ) latest
    WHERE last_completed_at < (${asOfStr}::timestamptz - INTERVAL '21 days')
    ORDER BY last_completed_at ASC
    LIMIT 3
  `);

  const asOfMs = asOf.getTime();
  return rows.map((r) => {
    const lastMs = new Date(r.last_completed_at).getTime();
    const days = Math.max(
      REBOOK_MIN_DAYS,
      Math.round((asOfMs - lastMs) / 86_400_000),
    );
    const fullName = formatName(r.first_name, r.last_name);
    return {
      firstName: fullName.split(/\s+/)[0] ?? fullName,
      weeksSince: Math.max(3, Math.floor(days / 7)),
    };
  });
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatName(
  first: string | null,
  last: string | null,
): string {
  if (first && last) return `${first} ${last}`;
  if (first) return first;
  if (last) return last;
  return "Customer";
}
