import { prisma } from "@/records/lib/prisma";

/** Inngest event that runs one connection's push (items, customers, invoices, payments, deposits). */
export const QUICKBOOKS_SYNC_EVENT = "village/quickbooks.sync" as const;

export type QuickBooksSyncTrigger =
  | "start"
  | "reconnect"
  | "customer_edited"
  | "invoice_sent"
  | "invoice_paid"
  | "invoice_edited"
  | "invoice_voided"
  | "owner_pick"
  /** A Stripe payout was itemized, failed, or arrived without itemizing. */
  | "payout"
  | "hourly"
  | "continue";

/**
 * Nudges the push for a business after Start sending, a reconnect, a
 * customer edit or an invoice send. Does nothing until the owner tapped
 * Start sending. The run works out what changed, so a nudge with nothing to
 * send just finds nothing. Never throws: an edit or a send must not fail
 * over QuickBooks.
 */
export async function queueQuickBooksSync(
  providerProfileId: string,
  trigger: QuickBooksSyncTrigger,
): Promise<void> {
  try {
    const connection = await prisma.quickBooksConnection.findUnique({
      where: { providerProfileId },
      select: { id: true, status: true, syncStartedAt: true },
    });
    if (!connection || connection.status !== "active" || !connection.syncStartedAt) return;
    const { inngest } = await import("@/records/inngest/client");
    await inngest.send({
      name: QUICKBOOKS_SYNC_EVENT,
      data: { connectionId: connection.id, trigger },
    });
  } catch (err) {
    console.error("[quickbooks] could not queue sync", {
      providerProfileId,
      trigger,
      err: String(err).slice(0, 200),
    });
  }
}
