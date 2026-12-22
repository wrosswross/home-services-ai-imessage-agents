import "server-only";

import { Prisma } from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";

/**
 * Lead receipts keep the person's form answers (address included) so the
 * lead sheet can show "From the form". They keep them only while the lead
 * and the connection exist: when either is deleted, or Meta's data deletion
 * callback names the connector, the answers go and the row stays (ids,
 * times, campaign and the counts Analytics reads). Receipts hold no name,
 * phone or email; those live on the lead and the customer, which the owner
 * controls.
 *
 * The migration's triggers redact on every delete of provider_leads, leads
 * and meta_page_connections, so no code path (a customer removed, an account
 * purge) can keep answers. This helper redacts first where Village deletes a
 * connection itself, and returns the count for the deletion status page.
 *
 * The spec sets no retention period, so there is no time-based sweep.
 */

export async function redactReceiptsForConnections(connectionIds: string[]): Promise<number> {
  if (connectionIds.length === 0) return 0;
  const result = await prisma.metaLeadReceipt.updateMany({
    where: { connectionId: { in: connectionIds }, redactedAt: null },
    data: { answers: Prisma.DbNull, redactedAt: new Date() },
  });
  return result.count;
}
