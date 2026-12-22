import "server-only";

import { prisma } from "@/records/lib/prisma";
import { readQboCustomer } from "@/records/lib/quickbooks/entities";
import { customerHash } from "@/records/lib/quickbooks/payloads";
import { recordSyncEvent } from "@/records/lib/quickbooks/sync-events";

/**
 * The owner's answer to "Which Lisa Park?": one of the QuickBooks customers,
 * or "Add as a new customer". Remembered as the customer's link, so it is
 * asked once. Saving a pick writes nothing to QuickBooks; the push makes the
 * new customer later (and only after Start sending).
 */

export type CustomerPickResult =
  | { ok: true }
  | { ok: false; reason: "not_found" | "already_linked" | "qbo_not_found" };

export async function saveCustomerPick(input: {
  connectionId: string;
  realmId: string;
  providerProfileId: string;
  customerId: string;
  qboCustomerId: string | null;
}): Promise<CustomerPickResult> {
  const customer = await prisma.customer.findFirst({
    where: { id: input.customerId, providerProfileId: input.providerProfileId },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      addressLine1: true,
      city: true,
      state: true,
      zip: true,
    },
  });
  if (!customer) return { ok: false, reason: "not_found" };

  const key = {
    connectionId_realmId_villageKind_villageId: {
      connectionId: input.connectionId,
      realmId: input.realmId,
      villageKind: "customer" as const,
      villageId: customer.id,
    },
  };
  const existing = await prisma.quickBooksLink.findUnique({
    where: key,
    select: { id: true, qboId: true, matchMethod: true },
  });
  // Already in QuickBooks (matched or made): changing that is the later Accounts and items screen.
  if (existing?.qboId && existing.matchMethod !== "owner_pick") {
    return { ok: false, reason: "already_linked" };
  }

  let data;
  if (input.qboCustomerId) {
    const qbo = await readQboCustomer(input.connectionId, input.qboCustomerId);
    if (!qbo) return { ok: false, reason: "qbo_not_found" };
    data = {
      qboId: qbo.id,
      qboName: qbo.displayName.slice(0, 500),
      syncToken: qbo.syncToken.slice(0, 32),
      matchMethod: "owner_pick" as const,
    };
  } else {
    data = { qboId: null, qboName: null, syncToken: null, matchMethod: "owner_new" as const };
  }

  const link = await prisma.quickBooksLink.upsert({
    where: key,
    create: {
      ...data,
      connectionId: input.connectionId,
      realmId: input.realmId,
      villageKind: "customer",
      villageId: customer.id,
      qboType: "Customer",
      lastPushedHash: customerHash(customer),
    },
    update: { ...data, lastPushedHash: customerHash(customer) },
    select: { id: true },
  });
  await recordSyncEvent({
    connectionId: input.connectionId,
    linkId: link.id,
    villageKind: "customer",
    villageId: customer.id,
    action: "match",
    status: input.qboCustomerId ? "sent" : "waiting",
    message: input.qboCustomerId ? "Picked by the owner" : "Owner chose a new customer",
  });
  return { ok: true };
}
