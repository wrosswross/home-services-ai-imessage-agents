import "server-only";

import { prisma } from "@/records/lib/prisma";

/** Matches the push's event code for "two or more possible matches". */
const TWO_MATCHES = "two_matches";

/**
 * Customers the push left for the owner (two or more possible matches) and
 * the owner hasn't picked for yet. Database only: no QuickBooks call, so
 * the QuickBooks screen can show the count on every open.
 */
export async function countCustomersToCheck(
  connectionId: string,
  realmId: string,
  since: Date,
): Promise<number> {
  const waiting = await prisma.quickBooksSyncEvent.findMany({
    where: {
      connectionId,
      villageKind: "customer",
      status: "needs_owner",
      errorCode: TWO_MATCHES,
      // Since this company was connected: a switch to another company starts over.
      createdAt: { gte: since },
    },
    distinct: ["villageId"],
    select: { villageId: true },
    take: 500,
  });
  if (waiting.length === 0) return 0;
  const picked = await prisma.quickBooksLink.count({
    where: {
      connectionId,
      realmId,
      villageKind: "customer",
      villageId: { in: waiting.map((row) => row.villageId) },
    },
  });
  return Math.max(0, waiting.length - picked);
}
