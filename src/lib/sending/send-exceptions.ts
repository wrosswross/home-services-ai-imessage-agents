// A send request sends. Vinny asks first only when something
// looks wrong: a big amount for a brand-new customer, an amount far from the
// job's price, a likely duplicate, or the owner's very first invoice.
// (No phone or email is E4: it never stalls, it hands the owner the link.)

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import type { SendableDocument } from "@/lib/sending/sendable-document";

export const BIG_NEW_CUSTOMER_CENTS = 50_000;
export const PRICE_DRIFT = 0.2;
export const DUPLICATE_WINDOW_DAYS = 3;

export type SendException =
  | { code: "big_new_customer" }
  | { code: "price_mismatch"; jobPriceCents: number }
  | { code: "possible_duplicate"; otherNumber: string | null; otherTotalCents: number }
  | { code: "first_invoice" };

const dollars = (cents: number) =>
  `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;

export async function checkSendExceptions(
  tenantId: string,
  doc: SendableDocument,
): Promise<SendException[]> {
  const found: SendException[] = [];

  if (doc.totalCents > BIG_NEW_CUSTOMER_CENTS) {
    const past = await prisma.$queryRaw<Array<{ n: bigint }>>(Prisma.sql`
      SELECT COUNT(*)::bigint AS n FROM public.bookings
      WHERE provider_profile_id = ${tenantId}::uuid
        AND status <> 'cancelled'
        AND scheduled_at < now()
        AND ${doc.bookingId ? Prisma.sql`id <> ${doc.bookingId}::uuid` : Prisma.sql`TRUE`}
        AND ${
          doc.customerId
            ? Prisma.sql`customer_id = ${doc.customerId}::uuid`
            : Prisma.sql`lower(customer_name) = lower(${doc.customerName})`
        }`);
    if (Number(past[0]?.n ?? 0) === 0) found.push({ code: "big_new_customer" });
  }

  if (doc.kind !== "invoice") return found;

  if (doc.bookingId) {
    const job = await prisma.$queryRaw<Array<{ price: number | null }>>(Prisma.sql`
      SELECT quoted_amount_cents AS price FROM public.bookings
      WHERE id = ${doc.bookingId}::uuid AND provider_profile_id = ${tenantId}::uuid LIMIT 1`);
    const price = job[0]?.price != null ? Number(job[0].price) : null;
    if (price && price > 0 && Math.abs(doc.totalCents - price) / price > PRICE_DRIFT) {
      found.push({ code: "price_mismatch", jobPriceCents: price });
    }
  }

  // Likely duplicate: another open invoice for the same job, or the
  // same customer and amount within a few days. A weekly regular's last
  // invoice is not a duplicate of this week's.
  const others = await prisma.$queryRaw<Array<{ number: string | null; total_cents: number }>>(Prisma.sql`
    SELECT invoice_number AS number, total_cents FROM public.invoices
    WHERE provider_profile_id = ${tenantId}::uuid
      AND id <> ${doc.id}::uuid
      AND status IN ('draft', 'sent', 'viewed', 'overdue')
      AND (
        ${doc.bookingId ? Prisma.sql`booking_id = ${doc.bookingId}::uuid` : Prisma.sql`FALSE`}
        OR (
          total_cents = ${doc.totalCents}
          AND created_at > now() - make_interval(days => ${DUPLICATE_WINDOW_DAYS})
          AND ${
            doc.customerId
              ? Prisma.sql`customer_id = ${doc.customerId}::uuid`
              : Prisma.sql`lower(customer_name) = lower(${doc.customerName})`
          }
        )
      )
    ORDER BY created_at DESC LIMIT 1`);
  if (others[0]) {
    found.push({
      code: "possible_duplicate",
      otherNumber: others[0].number,
      otherTotalCents: Number(others[0].total_cents),
    });
  }

  // First invoice ever: no other invoice at all, drafts included (an owner
  // with a stack of drafts they forwarded themselves is not new to this).
  const before = await prisma.$queryRaw<Array<{ n: bigint }>>(Prisma.sql`
    SELECT COUNT(*)::bigint AS n FROM public.invoices
    WHERE provider_profile_id = ${tenantId}::uuid AND id <> ${doc.id}::uuid AND status <> 'cancelled'`);
  if (Number(before[0]?.n ?? 0) === 0) found.push({ code: "first_invoice" });

  return found;
}

/** The same check as one plain question to the owner (fast paths with no model turn). */
export function exceptionQuestion(doc: SendableDocument, found: SendException[]): string {
  const first = found[0]!;
  const amount = dollars(doc.totalCents);
  const lead =
    first.code === "first_invoice"
      ? "That's your first invoice through Village."
      : first.code === "big_new_customer"
        ? `That's ${amount} and ${doc.customerName} is new.`
        : first.code === "price_mismatch"
          ? `The job was ${dollars(first.jobPriceCents)} and this is ${amount}.`
          : `${doc.customerName} already has an open invoice${first.otherNumber ? ` (${first.otherNumber})` : ""} for ${dollars(first.otherTotalCents)}.`;
  return `${lead} Send this one to ${doc.customerName} now?`;
}

/** One question covering what looked wrong, for an "ASK FIRST:" result. */
export function describeSendExceptions(doc: SendableDocument, found: SendException[]): string {
  const what = `${doc.kind === "invoice" ? "invoice" : "quote"} for ${doc.customerName} (${dollars(doc.totalCents)})`;
  const reasons = found.map((e) => {
    switch (e.code) {
      case "big_new_customer":
        return `it's over $500 and ${doc.customerName} hasn't had a job with them before`;
      case "price_mismatch":
        return `the job was priced at ${dollars(e.jobPriceCents)}`;
      case "possible_duplicate":
        return `${doc.customerName} already has an open invoice${e.otherNumber ? ` (${e.otherNumber})` : ""} for ${dollars(e.otherTotalCents)}`;
      case "first_invoice":
        return "it's their first invoice through Village";
    }
  });
  return (
    `ASK FIRST: nothing was sent. Before sending the ${what}, check once because ${reasons.join(", and ")}. ` +
    "Ask one short question (e.g. \"That's your first invoice through Village. Send it to her now?\"). " +
    "On yes, call this again with confirmed: true."
  );
}
