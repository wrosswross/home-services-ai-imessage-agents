import type { Prisma } from "@/records/db/client";
import type { BulkShiftInput } from "./types";

type TxClient = Prisma.TransactionClient;

/** Statuses that must not be bulk-shifted. */
export const TERMINAL_BOOKING_STATUSES = ["cancelled", "completed", "paid_out"] as const;

export type BulkShiftResult = {
  shiftedBookingIds: string[];
  customerPhones: string[];
};

/** Pure date math: add calendar days in UTC (preserves time-of-day). */
export function shiftScheduledAtByDays(scheduledAt: Date, days: number): Date {
  const next = new Date(scheduledAt);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

/**
 * Shift future non-terminal bookings from fromDate by N days.
 * Filter by agreementIds and/or providerServiceId (scoped to provider).
 */
export async function bulkShiftAgreementBookings(
  tx: TxClient,
  input: BulkShiftInput & { providerProfileId: string },
): Promise<BulkShiftResult> {
  const fromDate = new Date(input.fromDate);
  if (Number.isNaN(fromDate.getTime())) {
    throw new RangeError("Invalid fromDate");
  }

  const andFilters: Prisma.BookingWhereInput[] = [];

  if (input.agreementIds?.length) {
    andFilters.push({ serviceAgreementId: { in: input.agreementIds } });
  } else {
    andFilters.push({ serviceAgreementId: { not: null } });
  }

  if (input.providerServiceId) {
    andFilters.push({
      OR: [
        { providerServiceId: input.providerServiceId },
        {
          serviceAgreement: {
            providerServiceId: input.providerServiceId,
          },
        },
      ],
    });
  }

  const where: Prisma.BookingWhereInput = {
    providerProfileId: input.providerProfileId,
    scheduledAt: { gte: fromDate },
    status: { notIn: [...TERMINAL_BOOKING_STATUSES] },
    AND: andFilters,
  };

  const bookings = await tx.booking.findMany({
    where,
    select: {
      id: true,
      scheduledAt: true,
      customerPhone: true,
      serviceAgreement: {
        select: {
          customer: { select: { phone: true } },
        },
      },
    },
    orderBy: { scheduledAt: "asc" },
  });

  const shiftedBookingIds: string[] = [];
  const phoneSet = new Set<string>();

  for (const booking of bookings) {
    const nextAt = shiftScheduledAtByDays(booking.scheduledAt, input.days);
    await tx.booking.update({
      where: { id: booking.id },
      data: { scheduledAt: nextAt },
    });
    shiftedBookingIds.push(booking.id);

    const phone =
      booking.customerPhone?.trim() || booking.serviceAgreement?.customer.phone?.trim() || null;
    if (phone) phoneSet.add(phone);
  }

  return {
    shiftedBookingIds,
    customerPhones: [...phoneSet],
  };
}
