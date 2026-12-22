// Finding the record an owner means when they ask to fix or take back a
// quote, an expense or booking-page photos ("make Mike's quote $350", "the
// $40 gas one was wrong", "take down the gutter photos"). Reads only: Village
// makes every change (records-client).

import { Prisma } from "@prisma/client";

import { cleanCustomerName, namePattern } from "@/lib/provider/name-match";
import { prisma } from "@/lib/prisma";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type OpenQuote = { id: string; token: string; status: string; totalCents: number; customerName: string; createdAt: Date };

/** Quotes still out with the customer (draft, sent, viewed), newest first. */
export async function findOpenQuotes(
  tenantId: string,
  query: { id?: string | null; token?: string | null; customerName?: string | null },
): Promise<OpenQuote[]> {
  const id = query.id?.trim();
  const token = query.token?.trim();
  const name = query.customerName ? cleanCustomerName(query.customerName) : "";
  if (id && !UUID.test(id)) return [];
  if (!id && !token && !name) return [];
  const match = id
    ? Prisma.sql`id = ${id}::uuid`
    : token
      ? Prisma.sql`token = ${token}`
      : Prisma.sql`customer_name ~* ${namePattern(name)}`;
  const rows = await prisma.$queryRaw<
    Array<{ id: string; token: string; status: string; total_cents: number; customer_name: string; created_at: Date }>
  >(Prisma.sql`
    SELECT id, token, status::text AS status, total_cents, customer_name, created_at
    FROM public.quotes
    WHERE provider_profile_id = ${tenantId}::uuid
      AND status IN ('draft', 'sent', 'viewed')
      AND ${match}
    ORDER BY created_at DESC
    LIMIT 5`);
  return rows.map((r) => ({
    id: r.id,
    token: r.token,
    status: r.status,
    totalCents: Number(r.total_cents),
    customerName: r.customer_name,
    createdAt: r.created_at,
  }));
}

export type RecentExpense = { id: string; name: string; amountCents: number; expenseDate: Date; createdAt: Date };

export const EXPENSE_LOOKBACK_DAYS = 60;

/**
 * Expenses the owner could mean: by words in the name ("gas"), by amount, or
 * both, from the last 60 days, newest first. With neither, the latest few.
 */
export async function findRecentExpenses(
  tenantId: string,
  query: { id?: string | null; name?: string | null; amountCents?: number | null },
): Promise<RecentExpense[]> {
  const id = query.id?.trim();
  if (id && !UUID.test(id)) return [];
  const words = (query.name ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
  const rows = await prisma.$queryRaw<
    Array<{ id: string; name: string; amount_cents: number; expense_date: Date; created_at: Date }>
  >(Prisma.sql`
    SELECT id, name, amount_cents, expense_date, created_at
    FROM public.job_expenses
    WHERE provider_profile_id = ${tenantId}::uuid
      AND ${id ? Prisma.sql`id = ${id}::uuid` : Prisma.sql`created_at > now() - make_interval(days => ${EXPENSE_LOOKBACK_DAYS})`}
      AND ${query.amountCents != null ? Prisma.sql`amount_cents = ${query.amountCents}` : Prisma.sql`TRUE`}
      AND ${
        words.length > 0
          ? Prisma.join(
              words.map((w) => Prisma.sql`lower(name) LIKE ${`%${w}%`}`),
              " AND ",
            )
          : Prisma.sql`TRUE`
      }
    ORDER BY created_at DESC
    LIMIT 5`);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    amountCents: Number(r.amount_cents),
    expenseDate: r.expense_date,
    createdAt: r.created_at,
  }));
}

export type LivePhotoCard = { id: string; name: string; description: string | null; createdAt: Date };

/** Before/after cards on the booking page now, newest first, optionally matching words. */
export async function findLivePhotoCards(
  tenantId: string,
  query: { id?: string | null; hint?: string | null },
): Promise<LivePhotoCard[]> {
  const id = query.id?.trim();
  if (id && !UUID.test(id)) return [];
  const hint = id ? "" : query.hint;
  const words = (hint ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !["photo", "photos", "pics", "picture", "pictures", "the", "and", "that", "those", "one"].includes(w));
  const rows = await prisma.$queryRaw<Array<{ id: string; name: string; description: string | null; created_at: Date }>>(Prisma.sql`
    SELECT id, name, description, created_at
    FROM public.portfolio_projects
    WHERE provider_profile_id = ${tenantId}::uuid
      AND is_active = true
      AND ${id ? Prisma.sql`id = ${id}::uuid` : Prisma.sql`TRUE`}
      AND ${
        words.length > 0
          ? Prisma.join(
              words.map((w) => Prisma.sql`lower(name || ' ' || coalesce(description, '')) LIKE ${`%${w}%`}`),
              " AND ",
            )
          : Prisma.sql`TRUE`
      }
    ORDER BY created_at DESC
    LIMIT 5`);
  return rows.map((r) => ({ id: r.id, name: r.name, description: r.description, createdAt: r.created_at }));
}
