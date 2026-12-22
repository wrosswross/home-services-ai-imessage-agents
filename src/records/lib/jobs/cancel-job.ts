// Cancelling a job, for every surface that can do it: the dashboard (which
// tells the customer), and agents (Vinny, the Claude connector), which never
// message the customer without the owner's say-so. One function so a job one
// surface can create, every surface can cancel the same way.

import { emitBookingCancelled } from "@/records/lib/comms/booking-events";
import { loadBookingEventBase } from "@/records/lib/comms/booking-event-payload";
import { scheduleCardWhere } from "@/records/lib/jobs/schedule-sync";
import { prisma } from "@/records/lib/prisma";

export type CancelJobResult =
  | { ok: true; alreadyCancelled: boolean; customerNotified: boolean }
  | { ok: false; status: 404 | 409; error: string };

const FINISHED = new Set(["completed", "paid_out"]);

export async function cancelJobForProvider(
  providerProfileId: string,
  bookingId: string,
  opts: {
    notifyCustomer: boolean;
    cancelledBy?: "provider" | "admin";
    /** The dashboard has always allowed it; agents ask the owner instead. */
    allowFinished?: boolean;
    /** The caller already loaded the row (saves a read). */
    existing?: { id: string; status: string; providerProfileId: string };
  },
): Promise<CancelJobResult> {
  const existing =
    opts.existing ??
    (await prisma.booking.findUnique({
      where: { id: bookingId },
      select: { id: true, status: true, providerProfileId: true },
    }));
  if (!existing || existing.providerProfileId !== providerProfileId) {
    return { ok: false, status: 404, error: "Job not found" };
  }
  if (existing.status === "cancelled") return { ok: true, alreadyCancelled: true, customerNotified: false };
  if (FINISHED.has(existing.status) && !opts.allowFinished) {
    return { ok: false, status: 409, error: "This job is already done, so it can't be cancelled." };
  }

  // Capture the payload before flipping status so the cancellation invite
  // still carries the (now-cancelled) time, address, and service.
  const base = opts.notifyCustomer ? await loadBookingEventBase(bookingId) : null;

  await prisma.booking.update({
    where: { id: bookingId },
    data: { status: "cancelled", cancelledAt: new Date(), cancelledBy: opts.cancelledBy ?? "provider" },
  });

  // The customer hears about it only when the surface says so.
  if (base) {
    await emitBookingCancelled({
      bookingId,
      providerProfileId,
      customerEmail: base.customerEmail,
      scheduledAt: base.scheduledAt.toISOString(),
      durationMin: base.durationMin,
      address: base.address,
      service: base.service,
      days: base.days,
    });
  }

  const cancelCards = await prisma.smsMessage.findMany({
    where: scheduleCardWhere(providerProfileId, bookingId),
    select: { id: true, systemPayload: true },
  });
  for (const card of cancelCards) {
    const prevPayload =
      card.systemPayload && typeof card.systemPayload === "object" && !Array.isArray(card.systemPayload)
        ? (card.systemPayload as Record<string, unknown>)
        : {};
    await prisma.smsMessage.update({
      where: { id: card.id },
      data: {
        body: "Cancelled · Scheduled job",
        systemPayload: { ...prevPayload, bookingId, status: "cancelled" },
      },
    });
  }

  return { ok: true, alreadyCancelled: false, customerNotified: Boolean(base) };
}
