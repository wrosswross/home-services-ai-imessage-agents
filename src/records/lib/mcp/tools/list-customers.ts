import { z } from "zod";
import { prisma } from "@/records/lib/prisma";
import { LISTED_CUSTOMER_WHERE } from "@/records/lib/customers/lead-only";
import { phoneDigitsKey } from "@/records/lib/customers/phone-digits";
import { wallClockToProviderInstant } from "@/records/lib/calendar/wall-clock";
import { GROWTH_JOB_STATUSES } from "@/records/lib/growth/growth-moves";
import type { McpContext } from "@/records/lib/mcp/auth";
import { decodeCursor, encodeCursor, MCP_PAGE_SIZE_MAX, mcpSuccess } from "@/records/lib/mcp/respond";

/** Cap when enriching / filtering (mirrors GET /api/customers stats take). */
const CUSTOMER_FETCH_CAP = 200;

export const listCustomersInputSchema = {
  q: z.string().optional().describe("Search name, email, or phone (case-insensitive)."),
  lapseDays: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("Only customers with no jobs yet, or whose last job is older than N days."),
  bookedBefore: z
    .boolean()
    .optional()
    .describe(
      "Only customers who have had at least one job. Pair with lapseDays for win-back lists, so people who never hired the business are left out.",
    ),
  cursor: z
    .string()
    .optional()
    .describe("Opaque pagination cursor from a previous list_customers response."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MCP_PAGE_SIZE_MAX)
    .optional()
    .describe(`Page size (max ${MCP_PAGE_SIZE_MAX}).`),
};

/** Digits-only search key when the query looks like a phone number. */
function phoneSearchKey(q: string): string | null {
  const digits = q.replace(/\D/g, "");
  const nonDigit = q.replace(/[\d\s().+-]/g, "");
  if (nonDigit.length > 0 || digits.length < 7) return null;
  return phoneDigitsKey(digits);
}

export type CustomerRow = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
};

export type EnrichedCustomer = CustomerRow & {
  jobsCount: number;
  lastJobAt: string | null;
  totalCents: number;
};

/** Jobs count, last job, and paid total per customer (shared with the growth check). */
export async function enrichCustomers(
  providerProfileId: string,
  customers: CustomerRow[],
  timeZone: string | null | undefined,
): Promise<EnrichedCustomer[]> {
  if (customers.length === 0) return [];

  const ids = customers.map((c) => c.id);

  const [invoiceTotals, bookings] = await Promise.all([
    prisma.invoice.groupBy({
      by: ["customerId"],
      where: {
        providerProfileId,
        customerId: { in: ids },
        status: "paid",
      },
      _sum: { totalCents: true, refundedCents: true },
    }),
    // Jobs booked against a saved customer carry Booking.customerId; older
    // quote-first jobs only link through Quote.customerId. Most production
    // jobs have only the direct link, so reading just the quote one made
    // returning customers look like they never booked.
    prisma.booking.findMany({
      where: {
        providerProfileId,
        // Real jobs only: quotes, open or expired storefront holds, disputes,
        // and cancellations are not a visit the customer had.
        status: { in: [...GROWTH_JOB_STATUSES] },
        OR: [{ customerId: { in: ids } }, { quote: { customerId: { in: ids } } }],
      },
      select: {
        scheduledAt: true,
        customerId: true,
        quote: { select: { customerId: true } },
      },
    }),
  ]);

  const totalByCustomer = new Map<string, number>();
  for (const row of invoiceTotals) {
    if (row.customerId) {
      // Refunds reduce what the customer paid.
      totalByCustomer.set(
        row.customerId,
        (row._sum.totalCents ?? 0) - (row._sum.refundedCents ?? 0),
      );
    }
  }

  const jobsByCustomer = new Map<string, { count: number; lastAt: Date }>();
  for (const booking of bookings) {
    const customerId = booking.customerId ?? booking.quote?.customerId;
    if (!customerId) continue;
    const entry = jobsByCustomer.get(customerId);
    if (!entry) {
      jobsByCustomer.set(customerId, { count: 1, lastAt: booking.scheduledAt });
    } else {
      entry.count += 1;
      if (booking.scheduledAt > entry.lastAt) entry.lastAt = booking.scheduledAt;
    }
  }

  return customers.map((c) => {
    const jobs = jobsByCustomer.get(c.id) ?? null;
    return {
      ...c,
      jobsCount: jobs?.count ?? 0,
      lastJobAt: jobs ? wallClockToProviderInstant(jobs.lastAt, timeZone).toISOString() : null,
      totalCents: totalByCustomer.get(c.id) ?? 0,
    };
  });
}

function matchesLapse(customer: EnrichedCustomer, lapseDays: number, now: Date): boolean {
  if (!customer.lastJobAt) return true;
  const cutoff = new Date(now.getTime() - lapseDays * 24 * 60 * 60 * 1000);
  return new Date(customer.lastJobAt) < cutoff;
}

export async function listCustomers(
  ctx: McpContext,
  args: {
    q?: string;
    lapseDays?: number;
    bookedBefore?: boolean;
    cursor?: string;
    limit?: number;
  },
) {
  const limit = args.limit ?? MCP_PAGE_SIZE_MAX;
  const offset = decodeCursor(args.cursor);
  const q = args.q?.trim() ?? "";
  const phoneKey = q ? phoneSearchKey(q) : null;

  const select = {
    id: true,
    name: true,
    email: true,
    phone: true,
    city: true,
    state: true,
    zip: true,
  } as const;

  // Browsing the list leaves lead-only customers out, like the Customers tab.
  // A search by name or phone still finds them: chat must reach a lead.
  const listed = q ? [] : [LISTED_CUSTOMER_WHERE];

  let candidates: CustomerRow[];

  if (phoneKey) {
    const all = await prisma.customer.findMany({
      where: {
        providerProfileId: ctx.providerProfileId,
        phone: { not: null },
        AND: listed,
      },
      orderBy: { name: "asc" },
      take: CUSTOMER_FETCH_CAP,
      select,
    });
    candidates = all.filter((c) => phoneDigitsKey(c.phone) === phoneKey);
  } else {
    candidates = await prisma.customer.findMany({
      where: {
        providerProfileId: ctx.providerProfileId,
        AND: listed,
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: "insensitive" as const } },
                { email: { contains: q, mode: "insensitive" as const } },
                { phone: { contains: q, mode: "insensitive" as const } },
              ],
            }
          : {}),
      },
      orderBy: { name: "asc" },
      take: CUSTOMER_FETCH_CAP,
      select,
    });
  }

  let enriched = await enrichCustomers(ctx.providerProfileId, candidates, ctx.timezone);

  if (args.lapseDays != null) {
    const now = new Date();
    enriched = enriched.filter((c) => matchesLapse(c, args.lapseDays!, now));
  }

  if (args.bookedBefore) {
    enriched = enriched.filter((c) => c.jobsCount > 0);
  }

  const total = enriched.length;
  const page = enriched.slice(offset, offset + limit);
  const nextOffset = offset + page.length;
  const nextCursor = nextOffset < total ? encodeCursor(nextOffset) : null;

  const lapseNote =
    args.lapseDays != null
      ? args.bookedBefore
        ? ` (booked before, nothing in ${args.lapseDays}+ days)`
        : ` (lapsed ${args.lapseDays}+ days or never booked)`
      : args.bookedBefore
        ? " (booked before)"
        : "";
  const searchNote = q ? ` matching "${q}"` : "";

  return mcpSuccess({
    summary:
      total === 0
        ? `No customers found${searchNote}${lapseNote}.`
        : `Showing ${page.length} of ${total} customer${total === 1 ? "" : "s"}${searchNote}${lapseNote}.`,
    customers: page,
    total,
    nextCursor,
  });
}
