import { prisma } from "@/records/lib/prisma";
import { sendPushToUser } from "@/records/lib/push";
import { trackServerEvent } from "@/records/lib/posthog/track";
import type { NotificationType, Prisma } from "@/records/db/client";

// High-value business milestones we mirror into PostHog for the product-
// analytics funnel. Only these notification types are forwarded; for each one
// the recipient (`userId`) is the provider we already identify() on the client,
// so the server event lands on the same person's timeline.
const ANALYTICS_EVENT_BY_TYPE: Partial<Record<NotificationType, string>> = {
  invoice_paid: "invoice_paid",
};

interface CreateNotificationParams {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  data?: Prisma.InputJsonValue;
  dedupKey?: string;
  /**
   * When set with `dedupKey`, send APNs only if this call created the row.
   * Cron re-runs that hit the existing key stay in-app only.
   */
  pushOnCreate?: boolean;
}

export async function createNotification({
  userId,
  type,
  title,
  body,
  data,
  dedupKey,
  pushOnCreate,
}: CreateNotificationParams) {
  // Idempotent producers (cron/system events) pass a dedupKey. The unique
  // constraint guarantees a re-run never creates a duplicate row. Default is
  // in-app only (no push) so daily re-runs cannot spam the lock screen.
  // `pushOnCreate` is the exception: first insert wakes the phone, later
  // upserts stay silent (used by job_starts_soon).
  if (dedupKey) {
    if (pushOnCreate) {
      const existing = await prisma.notification.findUnique({ where: { dedupKey } });
      if (existing) return existing;
      try {
        const created = await prisma.notification.create({
          data: {
            userId,
            type,
            title,
            body,
            data: data ?? undefined,
            dedupKey,
          },
        });
        await deliverPush({ userId, title, body, data });
        await mirrorNotificationAnalytics({ userId, type, data });
        return created;
      } catch (err) {
        const raced = await prisma.notification.findUnique({ where: { dedupKey } });
        if (raced) return raced;
        throw err;
      }
    }

    return prisma.notification.upsert({
      where: { dedupKey },
      update: {},
      create: {
        userId,
        type,
        title,
        body,
        data: data ?? undefined,
        dedupKey,
      },
    });
  }

  // Non-dedup notifications are one-shot, user-facing events (booking accepted,
  // invoice viewed, job started, …). Create the in-app row, then mirror it to
  // the user's native devices as a push.
  const notification = await prisma.notification.create({
    data: {
      userId,
      type,
      title,
      body,
      data: data ?? undefined,
    },
  });

  // Best-effort: the in-app row above is the source of truth, so a push failure
  // (or push not being configured) must never break notification creation.
  await deliverPush({ userId, title, body, data });

  // Mirror allowlisted milestones (e.g. invoice_paid) into PostHog. This single
  // chokepoint covers every payment path (Stripe webhook, public pay, manual
  // mark-paid) without instrumenting each route. trackServerEvent swallows its
  // own errors, so analytics can never break notification creation.
  await mirrorNotificationAnalytics({ userId, type, data });

  return notification;
}

async function mirrorNotificationAnalytics(params: {
  userId: string;
  type: NotificationType;
  data?: Prisma.InputJsonValue;
}): Promise<void> {
  const analyticsEvent = ANALYTICS_EVENT_BY_TYPE[params.type];
  if (analyticsEvent) {
    const props =
      params.data && typeof params.data === "object" && !Array.isArray(params.data)
        ? (params.data as Record<string, unknown>)
        : undefined;
    // Recipient of invoice_paid is the provider owner; resolve their profile
    // id so the event joins group analytics.
    const providerProfile = await prisma.providerProfile.findUnique({
      where: { userId: params.userId },
      select: { id: true },
    });
    await trackServerEvent({
      distinctId: params.userId,
      event: analyticsEvent,
      providerProfileId: providerProfile?.id,
      properties: props,
    });
  }
}

async function deliverPush(params: {
  userId: string;
  title: string;
  body: string;
  data?: Prisma.InputJsonValue;
}): Promise<void> {
  try {
    await sendPushToUser({
      userId: params.userId,
      title: params.title,
      body: params.body,
      data: params.data,
    });
  } catch (err) {
    console.error("[notifications] push delivery failed", err);
  }
}

export async function notifyParentConsentApproved(params: {
  minorUserId: string;
  parentFirstName: string;
}) {
  return createNotification({
    userId: params.minorUserId,
    type: "parent_consent_approved",
    title: "Parent consent approved",
    body: `${params.parentFirstName} approved your account. Your profile is now public, so homeowners can find and book you.`,
  });
}

export async function notifyInvoiceViewed(params: {
  userId: string;
  invoiceId: string;
  invoiceNumber: string;
  customerName: string;
}) {
  return createNotification({
    userId: params.userId,
    type: "invoice_viewed",
    title: "Invoice Opened",
    body: `${params.customerName} viewed invoice ${params.invoiceNumber}.`,
    data: { invoice_id: params.invoiceId },
  });
}

export async function notifyBookingStatusChange(params: {
  bookingId: string;
  providerUserId: string;
  customerUserId: string;
  providerFirstName: string;
  customerFirstName: string;
  serviceName: string;
  newStatus: string;
}) {
  const {
    bookingId,
    providerUserId,
    customerUserId,
    providerFirstName,
    customerFirstName,
    serviceName,
    newStatus,
  } = params;

  const bookingData: Prisma.InputJsonValue = { booking_id: bookingId };

  switch (newStatus) {
    case "requested":
      await createNotification({
        userId: providerUserId,
        type: "booking_requested",
        title: "New Booking Request",
        body: `${customerFirstName} wants to book you for ${serviceName}.`,
        data: bookingData,
      });
      break;

    case "accepted":
      await createNotification({
        userId: customerUserId,
        type: "booking_accepted",
        title: "Booking Accepted",
        body: `${providerFirstName} accepted your ${serviceName} booking.`,
        data: bookingData,
      });
      break;

    case "cancelled":
      await createNotification({
        userId: providerUserId,
        type: "booking_cancelled",
        title: "Booking Cancelled",
        body: `The ${serviceName} booking with ${customerFirstName} was cancelled.`,
        data: bookingData,
      });
      await createNotification({
        userId: customerUserId,
        type: "booking_cancelled",
        title: "Booking Cancelled",
        body: `The ${serviceName} booking with ${providerFirstName} was cancelled.`,
        data: bookingData,
      });
      break;

    case "in_progress":
      await createNotification({
        userId: customerUserId,
        type: "job_started",
        title: "Job Started",
        body: `${providerFirstName} has started your ${serviceName} job.`,
        data: bookingData,
      });
      break;

    case "completed":
      await createNotification({
        userId: customerUserId,
        type: "job_completed",
        title: "Job Completed",
        body: `${providerFirstName} marked the ${serviceName} job as complete. Please review and confirm.`,
        data: bookingData,
      });
      break;

    case "confirmed":
      await createNotification({
        userId: providerUserId,
        type: "job_confirmed",
        title: "Job Confirmed",
        body: `${customerFirstName} confirmed the ${serviceName} job. Payment will be released.`,
        data: bookingData,
      });
      break;

    case "disputed":
      await createNotification({
        userId: providerUserId,
        type: "booking_cancelled",
        title: "Issue Reported",
        body: `${customerFirstName} reported an issue with the ${serviceName} job. An admin will review.`,
        data: bookingData,
      });
      break;
  }
}
