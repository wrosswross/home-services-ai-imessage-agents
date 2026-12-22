import "server-only";

import type { Prisma } from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";
import type { VillageCustomer, VillageItem } from "@/records/lib/quickbooks/match";
import { fromZonedParts } from "@/records/lib/service-agreements/timezone";

/**
 * What goes to QuickBooks for one business, from its send-from date.
 *
 * Customers: everyone on an invoice sent (or paid) on or after the send-from
 * date, for example "22 customers on invoices since Nov 1". Imported
 * invoices are history and never count, whatever date is picked. A
 * lead-only customer goes once an invoice to them is sent (the invoice needs
 * a QuickBooks customer), so the lead flag is not part of this rule. A
 * customer who came in with an import but has a new Village invoice goes
 * too: the new invoice isn't history, and matching usually finds them
 * already in QuickBooks.
 *
 * Items: every active service, package and add-on on the menu.
 */

export const SENT_INVOICE_STATUSES = ["sent", "viewed", "paid", "overdue"] as const;

/** Midnight of the send-from date in the business's time zone. */
export function syncFromInstant(syncFrom: Date, timeZone: string): Date {
  const key = syncFrom.toISOString().slice(0, 10);
  const parts = {
    year: Number(key.slice(0, 4)),
    month: Number(key.slice(5, 7)),
    day: Number(key.slice(8, 10)),
    hour: 0,
    minute: 0,
    second: 0,
  };
  try {
    return fromZonedParts(parts, timeZone);
  } catch {
    return fromZonedParts(parts, "America/New_York");
  }
}

/** Invoices that count as sent since `from` and aren't imported history. */
export function sentInvoiceSince(from: Date): Prisma.InvoiceWhereInput {
  return {
    status: { in: [...SENT_INVOICE_STATUSES] },
    source: { not: "import" },
    importBatchId: null,
    OR: [{ sentAt: { gte: from } }, { sentAt: null, paidAt: { gte: from } }],
  };
}

const CUSTOMER_SELECT = {
  id: true,
  name: true,
  email: true,
  phone: true,
  addressLine1: true,
  city: true,
  state: true,
  zip: true,
} as const;

export async function loadScopeCustomers(
  providerProfileId: string,
  from: Date,
): Promise<VillageCustomer[]> {
  return prisma.customer.findMany({
    where: {
      providerProfileId,
      invoices: { some: sentInvoiceSince(from) },
    },
    select: CUSTOMER_SELECT,
    orderBy: { createdAt: "asc" },
  });
}

export async function loadScopeItems(providerProfileId: string): Promise<VillageItem[]> {
  const [services, packages, addOns] = await Promise.all([
    prisma.providerService.findMany({
      where: { providerProfileId, isActive: true, deletedAt: null },
      select: { id: true, name: true, description: true, basePriceCents: true },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    }),
    prisma.servicePackage.findMany({
      where: { providerProfileId, isActive: true },
      select: { id: true, name: true, description: true, priceCents: true },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    }),
    prisma.addOn.findMany({
      where: { providerProfileId, isActive: true },
      select: { id: true, name: true, priceCents: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  return [
    ...services.map((row) => ({
      kind: "provider_service" as const,
      id: row.id,
      name: row.name,
      description: row.description,
      priceCents: row.basePriceCents,
    })),
    ...packages.map((row) => ({
      kind: "service_package" as const,
      id: row.id,
      name: row.name,
      description: row.description,
      priceCents: row.priceCents,
    })),
    ...addOns.map((row) => ({
      kind: "add_on" as const,
      id: row.id,
      name: row.name,
      description: null,
      priceCents: row.priceCents,
    })),
  ];
}

export const SCOPE_LINK_KINDS = [
  "customer",
  "provider_service",
  "service_package",
  "add_on",
] as const;

export type ScopeLink = {
  id: string;
  villageKind: (typeof SCOPE_LINK_KINDS)[number];
  villageId: string;
  qboId: string | null;
  qboName: string | null;
  syncToken: string | null;
  matchMethod: "email" | "phone" | "name" | "owner_pick" | "owner_new" | "created";
  lastPushedHash: string | null;
};

/** This company's links for customers and items, keyed `${kind}:${villageId}`. */
export async function loadScopeLinks(
  connectionId: string,
  realmId: string,
): Promise<Map<string, ScopeLink>> {
  const rows = await prisma.quickBooksLink.findMany({
    where: { connectionId, realmId, villageKind: { in: [...SCOPE_LINK_KINDS] } },
    select: {
      id: true,
      villageKind: true,
      villageId: true,
      qboId: true,
      qboName: true,
      syncToken: true,
      matchMethod: true,
      lastPushedHash: true,
    },
  });
  return new Map(
    rows.map((row) => [`${row.villageKind}:${row.villageId}`, row as unknown as ScopeLink]),
  );
}

export const linkKey = (kind: string, villageId: string): string => `${kind}:${villageId}`;
