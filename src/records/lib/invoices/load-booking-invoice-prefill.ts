import { prisma } from "@/records/lib/prisma";
import { bookingServiceName } from "@/records/lib/jobs/service-name";

/** The fields an invoice starts with when it is drafted from a booking. */
type InvoiceInitialData = {
  customerId?: string | null;
  customerName?: string;
  customerEmail?: string | null;
  customerPhone?: string | null;
  customerAddress?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  notes?: string | null;
  dueAt?: string | null;
  lineItems?: Array<{
    id?: string;
    type: string;
    referenceId?: string | null;
    name: string;
    description?: string | null;
    unitPriceCents: number;
    quantity: number;
    unitLabel?: string | null;
    parentLineItemId?: string | null;
  }>;
  quoteId?: string | null;
  bookingId?: string | null;
};

function formatBookingAddress(booking: {
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  zip: string;
}): string {
  const street = [booking.addressLine1, booking.addressLine2].filter(Boolean).join(", ");
  return `${street}, ${booking.city}, ${booking.state} ${booking.zip}`.trim();
}

/**
 * Prefill InvoiceBuilder from an owned booking. Prefers linked quote line
 * items when present; otherwise seeds customer + a service/amount line.
 */
export async function loadBookingInvoicePrefill(
  providerProfileId: string,
  bookingId: string,
): Promise<InvoiceInitialData | undefined> {
  const booking = await prisma.booking.findFirst({
    where: { id: bookingId, providerProfileId },
    select: {
      id: true,
      quoteId: true,
      customerId: true,
      customerName: true,
      customerEmail: true,
      customerPhone: true,
      customerNotes: true,
      quotedAmountCents: true,
      totalChargedCents: true,
      customServiceName: true,
      addressLine1: true,
      addressLine2: true,
      city: true,
      state: true,
      zip: true,
      latitude: true,
      longitude: true,
      customer: {
        select: { id: true, name: true, email: true, phone: true },
      },
      providerService: { select: { id: true, name: true } },
      bookingSubservices: {
        select: {
          quantity: true,
          subservice: {
            select: { id: true, name: true, basePriceCents: true, unitLabel: true },
          },
        },
      },
    },
  });
  if (!booking) return undefined;

  if (booking.quoteId) {
    const quote = await prisma.quote.findFirst({
      where: { id: booking.quoteId, providerProfileId },
      include: { lineItems: { orderBy: { sortOrder: "asc" } } },
    });
    if (quote) {
      return {
        customerId: quote.customerId,
        customerName: quote.customerName,
        customerEmail: quote.customerEmail,
        customerPhone: quote.customerPhone,
        customerAddress: quote.customerAddress,
        latitude: quote.latitude == null ? null : Number(quote.latitude),
        longitude: quote.longitude == null ? null : Number(quote.longitude),
        notes: quote.notes,
        quoteId: quote.id,
        bookingId: booking.id,
        lineItems: quote.lineItems.map((li) => ({
          type: li.type,
          referenceId: li.referenceId,
          name: li.name,
          description: li.description,
          unitPriceCents: li.unitPriceCents,
          quantity: li.quantity,
          unitLabel: li.unitLabel,
          parentLineItemId: li.parentLineItemId,
        })),
      };
    }
  }

  const customerName =
    booking.customer?.name?.trim() || booking.customerName?.trim() || "Customer";
  const amountCents = booking.totalChargedCents ?? booking.quotedAmountCents ?? 0;
  const serviceName = bookingServiceName(booking);

  const lineItems: InvoiceInitialData["lineItems"] =
    booking.bookingSubservices.length > 0
      ? booking.bookingSubservices.map((row) => ({
          type: "subservice",
          referenceId: row.subservice.id,
          name: row.subservice.name,
          unitPriceCents: row.subservice.basePriceCents,
          quantity: row.quantity,
          unitLabel: row.subservice.unitLabel,
        }))
      : amountCents > 0 || booking.providerService
        ? [
            {
              type: booking.providerService ? "service" : "custom",
              referenceId: booking.providerService?.id ?? null,
              name: serviceName,
              unitPriceCents: amountCents,
              quantity: 1,
            },
          ]
        : [];

  return {
    customerId: booking.customerId ?? booking.customer?.id ?? null,
    customerName,
    customerEmail: booking.customerEmail ?? booking.customer?.email ?? null,
    customerPhone: booking.customerPhone ?? booking.customer?.phone ?? null,
    customerAddress: formatBookingAddress(booking),
    latitude:
      Number(booking.latitude) === 0 && Number(booking.longitude) === 0
        ? null
        : Number(booking.latitude),
    longitude:
      Number(booking.latitude) === 0 && Number(booking.longitude) === 0
        ? null
        : Number(booking.longitude),
    notes: booking.customerNotes,
    bookingId: booking.id,
    lineItems,
  };
}
