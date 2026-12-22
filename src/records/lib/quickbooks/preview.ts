import "server-only";

import { prisma } from "@/records/lib/prisma";
import { listQboCustomers, listQboItems } from "@/records/lib/quickbooks/entities";
import { linkedCustomerQboIds, matchCustomers, matchItem } from "@/records/lib/quickbooks/match";
import {
  linkKey,
  loadScopeCustomers,
  loadScopeItems,
  loadScopeLinks,
  syncFromInstant,
} from "@/records/lib/quickbooks/sync-scope";
import type { QuickBooksPreview } from "@/records/lib/quickbooks/view-types";

/**
 * The first-sync counts on Ready to send: how many customers and
 * services QuickBooks already has (found) and how many Village will make
 * (new), plus each customer with two or more possible matches. Reads the
 * company's customer and item lists (CorePlus, one read per 1,000) and
 * writes nothing, here or in QuickBooks.
 */
export async function buildQuickBooksPreview(input: {
  connectionId: string;
  syncFrom: Date;
}): Promise<QuickBooksPreview> {
  const connection = await prisma.quickBooksConnection.findUniqueOrThrow({
    where: { id: input.connectionId },
    select: {
      id: true,
      realmId: true,
      providerProfileId: true,
      providerProfile: { select: { timezone: true } },
    },
  });
  const from = syncFromInstant(input.syncFrom, connection.providerProfile.timezone);
  const [customers, items, links] = await Promise.all([
    loadScopeCustomers(connection.providerProfileId, from),
    loadScopeItems(connection.providerProfileId),
    loadScopeLinks(connection.id, connection.realmId),
  ]);

  const unlinkedCustomers = customers.filter((c) => !links.has(linkKey("customer", c.id)));
  const unlinkedItems = items.filter((i) => !links.has(linkKey(i.kind, i.id)));
  const [qboCustomers, qboItems] = await Promise.all([
    unlinkedCustomers.length > 0 ? listQboCustomers(connection.id) : Promise.resolve([]),
    unlinkedItems.length > 0 ? listQboItems(connection.id) : Promise.resolve([]),
  ]);

  const preview: QuickBooksPreview = {
    customers: { total: customers.length, found: 0, created: 0, toCheck: [] },
    services: { total: items.length, found: 0, created: 0 },
  };

  const matches = matchCustomers(
    unlinkedCustomers,
    qboCustomers,
    linkedCustomerQboIds(links.values()),
  );
  for (const customer of customers) {
    const link = links.get(linkKey("customer", customer.id));
    if (link) {
      if (link.qboId) preview.customers.found += 1;
      else preview.customers.created += 1;
      continue;
    }
    const match = matches.get(customer.id)!;
    if (match.kind === "matched") preview.customers.found += 1;
    else if (match.kind === "new") preview.customers.created += 1;
    else {
      preview.customers.toCheck.push({
        customerId: customer.id,
        name: customer.name,
        phone: customer.phone,
        email: customer.email,
        candidates: match.candidates.map((row) => ({
          id: row.id,
          name: row.displayName,
          email: row.email,
          city: row.city,
        })),
      });
    }
  }

  for (const item of items) {
    if (links.has(linkKey(item.kind, item.id)) || matchItem(item.name, qboItems)) {
      preview.services.found += 1;
    } else {
      preview.services.created += 1;
    }
  }
  return preview;
}
