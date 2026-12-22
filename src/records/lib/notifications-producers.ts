import { prisma } from "@/records/lib/prisma";
import { isImportedRecord } from "@/records/lib/import/is-imported-record";
import { createNotification } from "@/records/lib/notifications";
import { bookingNotificationData } from "@/records/lib/notification-links";
import { isNonRoutableNanpPhone } from "@/records/lib/auth/phone";
import { formatJobAddress } from "@/records/lib/address/format-job-address";
import { formatBookingSlotLabel, wallClockToProviderInstant } from "@/records/lib/calendar/wall-clock";

const ACTIVE_BOOKING_STATUSES = ["accepted", "in_progress", "requested", "confirmed"] as const;

// Keep in sync with the messaging side/src/lib/delivery/customer-status-sms.ts
function customerStatusIdempotencyKey(bookingId: string, event: string): string {
  return `customer-status:${bookingId}:${event}`;
}

function composeOnTheWaySms(opts: { businessName: string; bodyOverride?: string | null }): string {
  if (opts.bodyOverride?.trim()) return opts.bodyOverride.trim();
  const name = opts.businessName.trim() || "Your provider";
  return `${name} is on the way.`;
}

function firstNameFromDisplayName(name: string | null | undefined): string | null {
  const first = name?.trim().split(/\s+/)[0];
  return first || null;
}

function composeStartsSoonSms(opts: {
  businessName: string;
  serviceName: string;
  timeLabel: string;
  customerFirstName?: string | null;
  addressLabel?: string | null;
  bodyOverride?: string | null;
}): string {
  if (opts.bodyOverride?.trim()) return opts.bodyOverride.trim();
  const business = opts.businessName.trim() || "Your provider";
  const service = opts.serviceName.trim() || "your visit";
  const when = opts.timeLabel.trim() || "the scheduled time";
  const address = opts.addressLabel?.trim();
  const place = address ? ` at ${address}` : "";
  const sentence = `${business} will arrive${place} around ${when} today for ${service}.`;
  const first = opts.customerFirstName?.trim();
  return first ? `Hi ${first}, ${sentence}` : sentence;
}

function formatStartsSoonLocation(b: {
  addressLine1: string;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}): { label: string; maps: string | null } {
  const label =
    formatJobAddress({
      line1: b.addressLine1,
      city: b.city,
      state: b.state,
      zip: b.zip,
    }).trim() || b.addressLine1.trim();
  const maps = label ? `https://maps.apple.com/?q=${encodeURIComponent(label)}` : null;
  return { label, maps };
}

/** How far ahead of a job's start the reminder goes out, at the earliest. */
const JOB_STARTS_SOON_LEAD_MINUTES = 30;
/** The job-starts-soon schedule, in Inngest and vercel.json alike. */
export const JOB_STARTS_SOON_CADENCE_MINUTES = 30;

export async function produceJobStartsSoon(now: Date = new Date()): Promise<{ produced: number }> {
  // Runs every 30 minutes (Inngest, with a vercel.json backup), so the window
  // is 30 minutes wide:
  // a job starting 30 to 60 minutes from now gets its reminder on this run.
  // Jobs on the hour or half hour hear exactly 30 minutes ahead.
  const windowStart = new Date(now.getTime() + JOB_STARTS_SOON_LEAD_MINUTES * 60 * 1000);
  const windowEnd = new Date(
    windowStart.getTime() + JOB_STARTS_SOON_CADENCE_MINUTES * 60 * 1000,
  );

  // `startsAt` is a wall-clock value stored in a UTC column (see
  // src/lib/calendar/wall-clock.ts), so it cannot be compared to `now`
  // directly: a 9:00 AM Eastern job is stored as 09:00Z but starts at 13:00Z.
  // Query every wall-clock value that could fall in the window for any zone
  // (UTC-12 to UTC+14), then keep rows whose real start is in the window.
  const candidateStart = new Date(windowStart.getTime() - 12 * 60 * 60 * 1000);
  const candidateEnd = new Date(windowEnd.getTime() + 14 * 60 * 60 * 1000);

  // Query JobDay so day 2+ of a multi-day job still fires. Dedup keys off
  // the jobDay id (not booking.scheduledAt) for the same reason.
  const candidateDays = await prisma.jobDay.findMany({
    where: {
      startsAt: { gte: candidateStart, lt: candidateEnd },
      status: { in: ["not_started", "in_progress"] },
      booking: { status: { in: [...ACTIVE_BOOKING_STATUSES] } },
    },
    include: {
      booking: {
        select: {
          id: true,
          addressLine1: true,
          city: true,
          state: true,
          zip: true,
          customerPhone: true,
          customerName: true,
          customer: { select: { phone: true } },
          customerProfile: { select: { user: { select: { phone: true } } } },
          providerProfileId: true,
          providerProfile: {
            select: { userId: true, timezone: true, businessName: true },
          },
          providerService: { select: { name: true } },
          serviceOffering: {
            select: { serviceCategory: { select: { name: true } } },
          },
        },
      },
    },
  });

  const jobDays = candidateDays.filter((day) => {
    const startsAt = wallClockToProviderInstant(
      day.startsAt,
      day.booking.providerProfile.timezone,
    ).getTime();
    return startsAt >= windowStart.getTime() && startsAt < windowEnd.getTime();
  });

  let produced = 0;
  for (const day of jobDays) {
    const b = day.booking;
    const customerPhone =
      b.customerPhone ?? b.customer?.phone ?? b.customerProfile?.user.phone ?? null;
    const serviceName = b.providerService?.name ?? b.serviceOffering?.serviceCategory?.name ?? "";
    const location = formatStartsSoonLocation(b);
    const timeLabel = formatBookingSlotLabel(day.startsAt, b.providerProfile.timezone);
    try {
      await createNotification({
        userId: b.providerProfile.userId,
        type: "job_starts_soon",
        title: "Job starts soon!",
        body: `${serviceName || "Your job"} starts at ${timeLabel}. Address: ${location.label}.${location.maps ? ` ${location.maps}` : ""}`,
        data: bookingNotificationData(b.id, day.startsAt, {
          job_day_id: day.id,
        }),
        dedupKey: `job_starts_soon:${day.id}`,
        pushOnCreate: true,
      });
      produced += 1;
    } catch (err) {
      console.error(`[job_starts_soon] notification failed for jobDay ${day.id}`, err);
    }

    // Customer-facing reminder via the messaging side. The transactional default is
    // on, so an older or temporarily unavailable comms service does not make a
    // scheduled customer reminder disappear.
    const {
      signedCommsFetch,
      CommsNotConfiguredError,
      resolveBookingCustomerCommunicationViaComms,
    } = await import("@/records/lib/comms/server");
    const communication = await resolveBookingCustomerCommunicationViaComms(
      b.providerProfileId,
      b.id,
      "appointmentReminders30m",
      true,
    );
    if (communication.enabled && customerPhone && !isNonRoutableNanpPhone(customerPhone)) {
      const composed = composeStartsSoonSms({
        businessName: b.providerProfile.businessName ?? "Your provider",
        serviceName,
        timeLabel,
        customerFirstName: firstNameFromDisplayName(b.customerName),
        addressLabel: location.label,
        bodyOverride: communication.bodyOverride,
      });
      const body = location.maps ? `${composed} ${location.maps}` : composed;
      try {
        await signedCommsFetch(b.providerProfileId, `/api/inbox/customer-sms`, {
          method: "POST",
          body: JSON.stringify({
            phoneE164: customerPhone,
            body,
            idempotencyKey: customerStatusIdempotencyKey(b.id, "starts_soon"),
            eventKind: "starts_soon",
            bookingId: b.id,
          }),
        });
      } catch (err) {
        // A provider without comms configured is an expected no-op, not a fault.
        if (!(err instanceof CommsNotConfiguredError)) {
          console.error(`[job_starts_soon] customer SMS failed for jobDay ${day.id}`, err);
        }
      }
    }
  }

  return { produced };
}

export async function producePaymentOverdue(now: Date = new Date()): Promise<{ produced: number }> {
  const cutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

  const overdue = await prisma.invoice.findMany({
    where: {
      status: { in: ["sent", "viewed"] },
      createdAt: { lt: cutoff },
      paidAt: null,
      // Autopay is still trying the saved card: not overdue yet.
      autopayStatus: { notIn: ["scheduled", "processing"] },
    },
    include: {
      providerProfile: { select: { userId: true } },
    },
  });

  let produced = 0;
  for (const inv of overdue) {
    // Imported invoices are history: never nagged.
    if (isImportedRecord(inv)) continue;
    try {
      await createNotification({
        userId: inv.providerProfile.userId,
        type: "payment_overdue",
        title: "Payment overdue",
        body: `Invoice #${inv.invoiceNumber} for ${inv.customerName} is still unpaid.`,
        data: {
          invoice_id: inv.id,
          invoice_number: inv.invoiceNumber,
          deepLink: `/invoices/${inv.id}`,
        },
        dedupKey: `payment_overdue:${inv.id}`,
      });
      produced += 1;
    } catch (err) {
      console.error(`[payment_overdue] notification failed for invoice ${inv.id}`, err);
    }
  }

  return { produced };
}

export async function produceAssignmentNeeded(
  now: Date = new Date(),
): Promise<{ produced: number }> {
  const horizon = new Date(now.getTime() + 24 * 60 * 60 * 1000);

  const bookings = await prisma.booking.findMany({
    where: {
      scheduledAt: { gte: now, lt: horizon },
      status: { in: [...ACTIVE_BOOKING_STATUSES] },
      crewDispatches: { none: {} },
    },
    include: {
      providerProfile: { select: { userId: true } },
      providerService: { select: { name: true } },
      serviceOffering: { select: { serviceCategory: { select: { name: true } } } },
    },
  });

  let produced = 0;
  for (const b of bookings) {
    const serviceName =
      b.providerService?.name ?? b.serviceOffering?.serviceCategory?.name ?? "A job";
    try {
      await createNotification({
        userId: b.providerProfile.userId,
        type: "assignment_needed",
        title: "Assignment needed",
        body: `${serviceName} still needs assignment for today's schedule.`,
        data: bookingNotificationData(b.id, b.scheduledAt),
        dedupKey: `assignment_needed:${b.id}:${b.scheduledAt.toISOString()}`,
      });
      produced += 1;
    } catch (err) {
      console.error(`[assignment_needed] notification failed for booking ${b.id}`, err);
    }
  }

  return { produced };
}

export async function produceCrewOnEta(dispatchId: string): Promise<{ produced: number }> {
  const dispatch = await prisma.crewDispatch.findUnique({
    where: { id: dispatchId },
    include: {
      crewMember: { select: { name: true } },
      providerProfile: { select: { userId: true, timezone: true, businessName: true } },
      booking: {
        select: {
          id: true,
          customerProfile: {
            select: { userId: true, user: { select: { phone: true } } },
          },
        },
      },
    },
  });

  if (!dispatch || dispatch.dispatchStatus !== "en_route") {
    return { produced: 0 };
  }

  const crewName = dispatch.crewMember?.name ?? "Your crew";
  const jobLabel = `${formatBookingSlotLabel(
    dispatch.scheduledAt,
    dispatch.providerProfile.timezone,
  )} ${dispatch.jobDescription}`;
  const body = `${crewName} is on the way to the ${jobLabel} job.`;

  let produced = 0;
  const customerUserId = dispatch.booking?.customerProfile?.userId;
  if (customerUserId) {
    await createNotification({
      userId: customerUserId,
      type: "crew_on_eta",
      title: "Crew on ETA",
      body,
      data: dispatch.booking?.id
        ? bookingNotificationData(dispatch.booking.id, dispatch.scheduledAt, {
            crew_dispatch_id: dispatch.id,
          })
        : { crew_dispatch_id: dispatch.id },
      dedupKey: `crew_on_eta:${dispatch.id}`,
    });
    produced += 1;
  }

  const bookingId = dispatch.booking?.id;
  const customerPhone = dispatch.booking?.customerProfile?.user?.phone;
  if (customerPhone && bookingId) {
    const { signedCommsFetch, CommsNotConfiguredError } = await import("@/records/lib/comms/server");
    const smsBody = composeOnTheWaySms({
      businessName: dispatch.providerProfile.businessName ?? "Your provider",
    });
    try {
      await signedCommsFetch(dispatch.providerProfileId, `/api/inbox/customer-sms`, {
        method: "POST",
        body: JSON.stringify({
          phoneE164: customerPhone,
          body: smsBody,
          idempotencyKey: customerStatusIdempotencyKey(bookingId, "on_the_way"),
          eventKind: "on_the_way",
          bookingId,
        }),
      });
    } catch (err) {
      if (!(err instanceof CommsNotConfiguredError)) {
        console.error("[crew_on_eta] customer SMS failed", err);
      }
    }
  }

  return { produced };
}
