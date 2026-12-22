import "server-only";

import { isMetaResultsOnForProvider } from "@/records/lib/meta/results/flag";
import { prisma } from "@/records/lib/prisma";

/** Inngest event that sends one connection's due results. */
export const META_RESULTS_SEND_EVENT = "village/meta-results.send" as const;

export type MetaResultsTrigger = "lead" | "booked" | "paid" | "daily" | "owner";

/**
 * Nudges the results send for a business after a lead comes in, a lead is
 * booked, or an invoice is paid. Does nothing (no query) when results are
 * off for the provider. The send itself works out what is due, so a nudge
 * for a customer who never came from an ad just finds nothing. Never throws:
 * a lead, a booking or a payment must not fail over this.
 */
export async function queueMetaResults(
  providerProfileId: string,
  trigger: MetaResultsTrigger,
): Promise<void> {
  try {
    if (!isMetaResultsOnForProvider(providerProfileId)) return;
    const connection = await prisma.metaPageConnection.findUnique({
      where: { providerProfileId },
      select: { id: true, status: true, sendResults: true },
    });
    if (!connection || connection.status !== "active" || !connection.sendResults) return;
    const { inngest } = await import("@/records/inngest/client");
    await inngest.send({
      name: META_RESULTS_SEND_EVENT,
      data: { connectionId: connection.id, trigger },
    });
  } catch (err) {
    console.error("[meta-results] could not queue", {
      providerProfileId,
      trigger,
      err: String(err).slice(0, 200),
    });
  }
}
