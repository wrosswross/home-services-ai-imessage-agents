import { prisma } from "@/records/lib/prisma";
import {
  reconcileCustomerDirectory,
  type CustomerDirectory,
  type DirectoryActivity,
} from "@/records/lib/customers/directory-reconciliation";
import { isHiddenLeadCustomer, LEAD_ONLY_SELECT } from "@/records/lib/customers/lead-only";

/**
 * Loads provider-owned customer and activity records, then reconciles them at
 * read time. This intentionally avoids rewriting historical foreign keys.
 */
export async function loadCustomerDirectory(providerProfileId: string): Promise<CustomerDirectory> {
  const [customerRows, bookings, quotes, invoices, inboundLeads] = await Promise.all([
    prisma.customer.findMany({
      where: { providerProfileId },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        addressLine1: true,
        city: true,
        state: true,
        zip: true,
        createdAt: true,
        ...LEAD_ONLY_SELECT,
      },
    }),
    prisma.booking.findMany({
      where: { providerProfileId },
      select: {
        id: true,
        customerId: true,
        customerProfileId: true,
        customerName: true,
        customerEmail: true,
        customerPhone: true,
        addressLine1: true,
        status: true,
        scheduledAt: true,
        createdAt: true,
        conversationId: true,
        quote: { select: { customerId: true } },
      },
    }),
    prisma.quote.findMany({
      where: { providerProfileId },
      select: {
        id: true,
        customerId: true,
        customerProfileId: true,
        customerName: true,
        customerEmail: true,
        customerPhone: true,
        customerAddress: true,
        status: true,
        totalCents: true,
        createdAt: true,
      },
    }),
    prisma.invoice.findMany({
      where: { providerProfileId },
      select: {
        id: true,
        customerId: true,
        customerProfileId: true,
        customerName: true,
        customerEmail: true,
        customerPhone: true,
        customerAddress: true,
        status: true,
        totalCents: true,
        tipCents: true,
        paidAt: true,
        dueAt: true,
        bookingId: true,
        sentVia: true,
        createdAt: true,
      },
    }),
    prisma.lead.findMany({
      where: { sourceProviderId: providerProfileId },
      select: { phone: true },
    }),
  ]);

  // Lead-only customers are not customers yet: leave them and their requests
  // and quotes out, or they would come back as activity-only rows.
  const hiddenIds = new Set<string>();
  const customers = [];
  for (const { leadOnly, _count, ...row } of customerRows) {
    if (isHiddenLeadCustomer({ leadOnly, _count })) hiddenIds.add(row.id);
    else customers.push(row);
  }
  // A booking made from a quote's public link carries no customerId of its
  // own; it belongs to the quote's customer (the customer details screen
  // reads it the same way), not to whoever is oldest with that email.
  const bookingsWithOwner = bookings.map(({ quote, ...booking }) => ({
    ...booking,
    customerId: booking.customerId ?? quote?.customerId ?? null,
  }));
  const shown = <T extends { customerId: string | null }>(rows: T[]): T[] =>
    hiddenIds.size === 0 ? rows : rows.filter((r) => !r.customerId || !hiddenIds.has(r.customerId));

  const customerProfileIds = new Set<string>();
  for (const record of [...bookingsWithOwner, ...quotes, ...invoices]) {
    if (record.customerProfileId) customerProfileIds.add(record.customerProfileId);
  }

  const profiles =
    customerProfileIds.size === 0
      ? []
      : await prisma.customerProfile.findMany({
          where: { id: { in: Array.from(customerProfileIds) } },
          select: {
            id: true,
            userId: true,
            addressLine1: true,
            city: true,
            state: true,
            zip: true,
            user: {
              select: {
                firstName: true,
                lastName: true,
                email: true,
                phone: true,
              },
            },
          },
        });

  const activities: DirectoryActivity[] = [
    ...shown(bookingsWithOwner).map((booking) => ({
      kind: "booking" as const,
      id: booking.id,
      customerId: booking.customerId,
      customerProfileId: booking.customerProfileId,
      customerName: booking.customerName,
      customerEmail: booking.customerEmail,
      customerPhone: booking.customerPhone,
      customerAddress: booking.addressLine1,
      status: booking.status,
      scheduledAt: booking.scheduledAt,
      createdAt: booking.createdAt,
      conversationId: booking.conversationId,
    })),
    ...shown(quotes).map((quote) => ({
      kind: "quote" as const,
      ...quote,
    })),
    ...shown(invoices).map((invoice) => ({
      kind: "invoice" as const,
      ...invoice,
    })),
  ];

  return reconcileCustomerDirectory({
    customers,
    profiles,
    activities,
    recommendationPhones: inboundLeads.map((lead) => lead.phone),
  });
}
