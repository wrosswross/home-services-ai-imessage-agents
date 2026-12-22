import { formatJobAddress } from "@/records/lib/address/format-job-address";
import { prisma } from "@/records/lib/prisma";
import { captureException } from "@/records/lib/server/observability";
import {
  invoiceOnBookingComplete,
  type InvoiceOnCompleteResult,
} from "@/records/lib/service-agreements/invoice-on-complete";
import {
  computeInvoiceTotals,
  formatInvoiceNumber,
  generateInvoiceToken,
} from "@/records/lib/validations/invoice";
import { Prisma } from "@/records/db/client";

export type EnsureDraftInvoiceResult =
  | { status: "noop"; reason: string }
  | { status: "created"; invoiceId: string; source: "quote" | "booking" | "agreement" }
  | { status: "idempotent"; invoiceId: string; source: "quote" | "booking" | "agreement" }
  | { status: "agreement"; result: InvoiceOnCompleteResult };

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

function formatBookingAddress(parts: {
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  zip: string;
}): string | null {
  const formatted = formatJobAddress({
    line1: parts.addressLine1,
    line2: parts.addressLine2,
    city: parts.city,
    state: parts.state,
    zip: parts.zip,
  }).trim();
  return formatted || null;
}

type DraftLine = {
  type: "service" | "subservice" | "custom" | "package" | "addon" | "credit";
  name: string;
  description: string | null;
  unitPriceCents: number;
  quantity: number;
  unitLabel: string | null;
  lineTotalCents: number;
  sortOrder: number;
  referenceId: string | null;
};

/**
 * Idempotent draft invoice for a completed booking.
 *
 * - ServiceAgreement + on_complete: delegates to `invoiceOnBookingComplete`
 *   (create + optional auto-send) without changing that path.
 * - One-off jobs: creates a draft from the accepted quote when present,
 *   otherwise from booking customer/service amounts. Never auto-sends;
 *   the provider must review before QR collection.
 */
export async function ensureDraftInvoiceForCompletedBooking(
  bookingId: string,
): Promise<EnsureDraftInvoiceResult> {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: {
      id: true,
      status: true,
      providerProfileId: true,
      providerServiceId: true,
      quoteId: true,
      customerId: true,
      customerName: true,
      customerEmail: true,
      customerPhone: true,
      customerNotes: true,
      quotedAmountCents: true,
      totalChargedCents: true,
      addressLine1: true,
      addressLine2: true,
      city: true,
      state: true,
      zip: true,
      serviceAgreementId: true,
      serviceAgreement: {
        select: { id: true, invoicePolicy: true },
      },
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
      invoices: {
        orderBy: { createdAt: "asc" },
        take: 1,
        select: { id: true, serviceAgreementId: true },
      },
    },
  });

  if (!booking) {
    return { status: "noop", reason: "booking_not_found" };
  }

  // Preserve standing-plan auto-invoice + send behavior.
  if (booking.serviceAgreementId && booking.serviceAgreement?.invoicePolicy === "on_complete") {
    const result = await invoiceOnBookingComplete(bookingId);
    if (result.status === "created") {
      return { status: "created", invoiceId: result.invoiceId, source: "agreement" };
    }
    if (result.status === "idempotent") {
      const existing =
        booking.invoices[0] ??
        (await prisma.invoice.findFirst({
          where: {
            bookingId: booking.id,
            serviceAgreementId: booking.serviceAgreementId,
          },
          select: { id: true },
          orderBy: { createdAt: "asc" },
        }));
      if (existing) {
        return { status: "idempotent", invoiceId: existing.id, source: "agreement" };
      }
      return { status: "agreement", result };
    }
    return { status: "agreement", result };
  }

  if (booking.status !== "completed" && booking.status !== "confirmed") {
    return { status: "noop", reason: "booking_not_completed" };
  }

  const existing = booking.invoices[0];
  if (existing) {
    return {
      status: "idempotent",
      invoiceId: existing.id,
      source: existing.serviceAgreementId ? "agreement" : "booking",
    };
  }

  let lineItems: DraftLine[] = [];
  let customerName = booking.customer?.name?.trim() || booking.customerName?.trim() || "Customer";
  let customerEmail = booking.customerEmail ?? booking.customer?.email ?? null;
  let customerPhone = booking.customerPhone ?? booking.customer?.phone ?? null;
  let customerAddress = formatBookingAddress(booking);
  let customerId = booking.customerId ?? booking.customer?.id ?? null;
  let quoteId: string | null = null;
  let source: "quote" | "booking" = "booking";
  let notes: string | null = booking.customerNotes;

  if (booking.quoteId) {
    const quote = await prisma.quote.findFirst({
      where: {
        id: booking.quoteId,
        providerProfileId: booking.providerProfileId,
        status: "accepted",
      },
      include: { lineItems: { orderBy: { sortOrder: "asc" } } },
    });
    if (quote && quote.lineItems.length > 0) {
      source = "quote";
      quoteId = quote.id;
      customerName = quote.customerName;
      customerEmail = quote.customerEmail;
      customerPhone = quote.customerPhone;
      customerAddress = quote.customerAddress;
      customerId = quote.customerId ?? customerId;
      notes = quote.notes;
      // Flat copy: quote parent UUIDs cannot map onto new invoice line item ids.
      lineItems = quote.lineItems.map((li, index) => ({
        type: li.type,
        name: li.name,
        description: li.description,
        unitPriceCents: li.unitPriceCents,
        quantity: li.quantity,
        unitLabel: li.unitLabel,
        lineTotalCents: li.lineTotalCents,
        sortOrder: index,
        referenceId: li.referenceId,
      }));
    }
  }

  if (lineItems.length === 0) {
    source = "booking";
    if (booking.bookingSubservices.length > 0) {
      lineItems = booking.bookingSubservices.map((row, index) => {
        const unitPriceCents = row.subservice.basePriceCents;
        const quantity = row.quantity;
        return {
          type: "subservice" as const,
          name: row.subservice.name,
          description: null,
          unitPriceCents,
          quantity,
          unitLabel: row.subservice.unitLabel,
          lineTotalCents: Math.round(unitPriceCents * quantity),
          sortOrder: index,
          referenceId: row.subservice.id,
        };
      });
    } else {
      const amountCents = booking.totalChargedCents ?? booking.quotedAmountCents ?? 0;
      const serviceName = booking.providerService?.name?.trim() || "Service";
      if (amountCents <= 0 && !booking.providerService) {
        return { status: "noop", reason: "no_billable_line_items" };
      }
      lineItems = [
        {
          type: booking.providerService ? "service" : "custom",
          name: serviceName,
          description: null,
          unitPriceCents: amountCents,
          quantity: 1,
          unitLabel: null,
          lineTotalCents: amountCents,
          sortOrder: 0,
          referenceId: booking.providerService?.id ?? null,
        },
      ];
    }
  }

  const totals = computeInvoiceTotals(lineItems);

  try {
    const outcome = await prisma.$transaction(async (tx) => {
      // Same booking lock as a booking page prepayment (record-prepayment.ts),
      // so Done and the payment webhook never both make an invoice.
      await tx.$queryRaw`SELECT 1 FROM bookings WHERE id = ${booking.id}::uuid FOR UPDATE`;
      const raced = await tx.invoice.findFirst({
        where: { bookingId: booking.id },
        select: { id: true },
        orderBy: { createdAt: "asc" },
      });
      if (raced) {
        return { invoiceId: raced.id, created: false as const };
      }

      const updatedProvider = await tx.providerProfile.update({
        where: { id: booking.providerProfileId },
        data: {
          nextInvoiceNumber: { increment: 1 },
          invoicesUsedThisMonth: { increment: 1 },
        },
      });
      const invoiceNumber = formatInvoiceNumber(updatedProvider.nextInvoiceNumber - 1);
      const token = generateInvoiceToken();

      const created = await tx.invoice.create({
        data: {
          providerProfileId: booking.providerProfileId,
          customerId,
          customerName,
          customerEmail,
          customerPhone,
          customerAddress,
          invoiceNumber,
          status: "draft",
          subtotalCents: totals.subtotalCents,
          serviceFeeCents: totals.serviceFeeCents,
          totalCents: totals.totalCents,
          // Counted above, so a later send doesn't count it again.
          usageCountedAt: new Date(),
          notes,
          quoteId,
          bookingId: booking.id,
          token,
          lineItems: {
            create: lineItems.map((li) => ({
              type: li.type,
              name: li.name,
              description: li.description,
              unitPriceCents: li.unitPriceCents,
              quantity: li.quantity,
              unitLabel: li.unitLabel,
              lineTotalCents: li.lineTotalCents,
              sortOrder: li.sortOrder,
              referenceId: li.referenceId,
            })),
          },
        },
        select: { id: true },
      });
      return { invoiceId: created.id, created: true as const };
    });

    if (!outcome.created) {
      return { status: "idempotent", invoiceId: outcome.invoiceId, source };
    }
    return { status: "created", invoiceId: outcome.invoiceId, source };
  } catch (err) {
    if (isUniqueViolation(err)) {
      const found = await prisma.invoice.findFirst({
        where: { bookingId: booking.id },
        select: { id: true },
        orderBy: { createdAt: "asc" },
      });
      if (found) {
        return { status: "idempotent", invoiceId: found.id, source };
      }
      return { status: "noop", reason: "unique_violation_without_row" };
    }
    captureException(err, {
      context: "ensureDraftInvoiceForCompletedBooking",
      bookingId,
    });
    throw err;
  }
}
