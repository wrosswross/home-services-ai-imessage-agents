// Lead-only customers (Customer.leadOnly): people created from a lead who
// have not booked. The Customers list and search leave them out; lead sheets,
// the quote and invoice pickers and chat still find them (leads build spec,
// section 3).
//
// The flag is cleared at the first booking (src/lib/provider-leads/capture.ts
// noteLeadBooked). As a backstop for any booking path that does not clear it,
// a lead-only customer with a confirmed booking, an accepted quote or a signed
// plan still shows: someone who booked never vanishes from Customers.

import type { Prisma } from "@/records/db/client";

import { SIGNED_PLAN_STATUSES, UNCONFIRMED_BOOKING_STATUSES } from "@/records/lib/provider-leads/facts";

const confirmedBooking = {
  status: { notIn: [...UNCONFIRMED_BOOKING_STATUSES] },
} satisfies Prisma.BookingWhereInput;
const acceptedQuote = { status: "accepted" } satisfies Prisma.QuoteWhereInput;
const signedPlan = {
  status: { in: [...SIGNED_PLAN_STATUSES] },
} satisfies Prisma.ServiceAgreementWhereInput;

/** Customers the Customers list and search show. AND it with the rest. */
export const LISTED_CUSTOMER_WHERE = {
  OR: [
    { leadOnly: false },
    { bookings: { some: confirmedBooking } },
    { quotes: { some: acceptedQuote } },
    { serviceAgreements: { some: signedPlan } },
  ],
} satisfies Prisma.CustomerWhereInput;

/** Add to a customer select to tell hidden lead-only rows apart in memory. */
export const LEAD_ONLY_SELECT = {
  leadOnly: true,
  _count: {
    select: {
      bookings: { where: confirmedBooking },
      quotes: { where: acceptedQuote },
      serviceAgreements: { where: signedPlan },
    },
  },
} satisfies Prisma.CustomerSelect;

export interface LeadOnlyFacts {
  leadOnly?: boolean | null;
  _count?: { bookings?: number; quotes?: number; serviceAgreements?: number } | null;
}

/** The in-memory twin of LISTED_CUSTOMER_WHERE. */
export function isHiddenLeadCustomer(row: LeadOnlyFacts): boolean {
  if (!row.leadOnly) return false;
  const counts = row._count;
  return !(
    (counts?.bookings ?? 0) > 0 ||
    (counts?.quotes ?? 0) > 0 ||
    (counts?.serviceAgreements ?? 0) > 0
  );
}
