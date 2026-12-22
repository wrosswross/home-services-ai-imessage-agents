import { prisma } from "@/records/lib/prisma";

/**
 * Link a booking to a quote once the quote is sent (not on draft create),
 * so abandoning a draft does not sticky-claim the pipeline Requested card.
 */
export async function attachBookingToQuote(args: {
  bookingId: string;
  quoteId: string;
  providerProfileId: string;
  quotedAmountCents?: number;
}): Promise<void> {
  await prisma.booking.updateMany({
    where: {
      id: args.bookingId,
      providerProfileId: args.providerProfileId,
    },
    data: {
      quoteId: args.quoteId,
      ...(args.quotedAmountCents != null
        ? { quotedAmountCents: args.quotedAmountCents }
        : {}),
    },
  });
}
