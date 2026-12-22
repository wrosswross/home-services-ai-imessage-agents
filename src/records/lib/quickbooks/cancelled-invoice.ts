import "server-only";

import { prisma } from "@/records/lib/prisma";
import { mirrorQuickBooksEvent } from "@/records/lib/quickbooks/needs-you";
import { loadLastEvents, setNeedsYouUnsent } from "@/records/lib/quickbooks/sync-events";

/**
 * An invoice cancelled (voided) in Village leaves every open quickbooks_sync
 * Needs You item it was on: there's nothing left for the owner to decide
 * about it. Called by the cancel route and the comms void, right after the
 * status changes. A sent invoice already in QuickBooks is still voided there
 * by the next pass; if QuickBooks refuses that void, the pass raises its own
 * item.
 *
 * Only an invoice whose newest QuickBooks event is a hold (or a resolve comms
 * never got) is on an item, so nothing is sent for the rest. When comms
 * can't be reached the event is marked unsent and the next pass, at the
 * latest the hourly sweep's, resolves it. Never throws: a cancel must not
 * fail over QuickBooks.
 */
export async function resolveQuickBooksItemsForCancelledInvoice(
  providerProfileId: string,
  invoiceId: string,
): Promise<void> {
  try {
    const connection = await prisma.quickBooksConnection.findUnique({
      where: { providerProfileId },
      select: { id: true },
    });
    if (!connection) return;
    const last = await loadLastEvents(connection.id, [invoiceId]);
    const open = (["invoice", "invoice_payment"] as const).flatMap((kind) => {
      const event = last.get(`${kind}:${invoiceId}`);
      return event?.id && (event.status !== "sent" || event.needsYouUnsent) ? [event.id] : [];
    });
    if (open.length === 0) return;
    const delivered = await mirrorQuickBooksEvent(providerProfileId, {
      kind: "resolved",
      invoiceId,
    });
    await setNeedsYouUnsent(open, !delivered);
  } catch (err) {
    console.error("[quickbooks] could not resolve Needs You for a cancelled invoice", {
      invoiceId,
      err: String(err).slice(0, 200),
    });
  }
}
