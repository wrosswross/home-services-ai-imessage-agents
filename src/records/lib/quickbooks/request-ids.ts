import "server-only";

import { prisma } from "@/records/lib/prisma";
import { qboRequestId } from "@/records/lib/quickbooks/payloads";

/**
 * The `requestid` for one QuickBooks create, and what changes it.
 *
 * Intuit answers a repeated requestid with its first answer. That is what
 * keeps a create retried after a timeout or an Intuit 5xx from making a
 * second record, so those keep the same id. But a rejection is an answer
 * too: after QuickBooks turns a create down (a 4xx Fault), retrying with the
 * same id gets the cached rejection back even once the owner fixed the cause.
 * So each rejection is counted (quickbooks_request_retries) and the count
 * goes into the next try's ids. Before any rejection the ids are the ones
 * Village always sent, so a create in flight when this shipped keeps its id.
 */

export type RequestIds = {
  /** The id for one try; a name or number candidate goes in `extra`. */
  id: (extra?: readonly string[]) => string;
  /** QuickBooks turned the create down: every id of the next try is new. */
  rejected: () => Promise<void>;
};

/**
 * `record` names the create: connection, company, kind and Village id (or
 * the special item's own key), without the candidate.
 */
export async function loadRequestIds(
  connectionId: string,
  record: readonly string[],
): Promise<RequestIds> {
  const requestKey = qboRequestId(record);
  const row = await prisma.quickBooksRequestRetry.findUnique({
    where: { connectionId_requestKey: { connectionId, requestKey } },
    select: { rejections: true },
  });
  const rejections = row?.rejections ?? 0;
  let counted = false;
  return {
    id: (extra = []) =>
      qboRequestId(
        rejections > 0 ? [...record, ...extra, `rejected:${rejections}`] : [...record, ...extra],
      ),
    rejected: async () => {
      if (counted) return;
      counted = true;
      await prisma.quickBooksRequestRetry.upsert({
        where: { connectionId_requestKey: { connectionId, requestKey } },
        create: { connectionId, requestKey, rejections: rejections + 1 },
        update: { rejections: rejections + 1 },
      });
    },
  };
}
