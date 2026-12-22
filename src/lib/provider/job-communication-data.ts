import { Prisma, type TransportDeliveryStatus } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import {
  projectJobCommunications,
  type JobCommunicationOutcome,
  type JobCommunicationProjectionItem,
} from "@/lib/provider/job-communication-projection";
import {
  readReviewPolicy,
  resolveReviewAskDefault,
} from "@/lib/provider/review-policy";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import type { CustomerCommunicationControlId } from "@/lib/provider/customer-communication-policy";

type BookingCommunicationRow = {
  id: string;
  scheduled_at: Date;
  completed_at: Date | null;
  paid_at: Date | null;
  customer_phone: string | null;
  customer_email: string | null;
  customer_id: string | null;
  job_day_ids: string[];
  /** Latest invoice's "Also request a review" flag; null when no invoice. */
  has_invoice: boolean;
  request_review_on_paid: boolean | null;
};

type DispatchMetadata = {
  dispatchIdempotencyKey?: string;
  messageId?: string;
  channel?: "sms" | "email";
};

export class JobCommunicationNotFoundError extends Error {
  constructor() {
    super("Job not found");
    this.name = "JobCommunicationNotFoundError";
  }
}

export function mapTransportStatus(
  status: TransportDeliveryStatus | null,
): JobCommunicationOutcome["status"] {
  if (status === "delivered") return "delivered";
  if (status === "failed") return "failed";
  return "accepted";
}

function controlFromIdempotencyKey(
  key: string,
): JobCommunicationProjectionItem["id"] | null {
  if (key.startsWith("job-starts-soon-customer:"))
    return "appointmentReminders30m";
  if (key.startsWith("mark-job-status:")) return "statusUpdates";
  if (key.startsWith("review-request:")) return "reviewRequests";
  if (key.startsWith("customer-status:")) {
    if (key.endsWith(":starts_soon") || key.endsWith(":confirm_24h")) {
      return key.endsWith(":starts_soon")
        ? "appointmentReminders30m"
        : "appointmentConfirmations24h";
    }
    if (key.endsWith(":review_request")) return "reviewRequests";
    if (
      key.endsWith(":on_the_way") ||
      key.endsWith(":arrived") ||
      key.endsWith(":running_late") ||
      key.endsWith(":completed")
    ) {
      return "statusUpdates";
    }
  }
  return null;
}

async function loadBooking(
  tenantId: string,
  bookingId: string,
): Promise<BookingCommunicationRow> {
  const rows = await prisma.$queryRaw<BookingCommunicationRow[]>(Prisma.sql`
    SELECT
      b.id,
      b.scheduled_at,
      b.completed_at,
      (
        SELECT MAX(i.paid_at)
        FROM public.invoices i
        WHERE i.provider_profile_id = ${tenantId}::uuid
          AND i.booking_id = b.id
          AND i.paid_at IS NOT NULL
      ) AS paid_at,
      EXISTS (
        SELECT 1 FROM public.invoices i
        WHERE i.provider_profile_id = ${tenantId}::uuid
          AND i.booking_id = b.id
      ) AS has_invoice,
      (
        SELECT i.request_review_on_paid
        FROM public.invoices i
        WHERE i.provider_profile_id = ${tenantId}::uuid
          AND i.booking_id = b.id
        ORDER BY i.created_at DESC
        LIMIT 1
      ) AS request_review_on_paid,
      COALESCE(b.customer_phone, c.phone, u.phone) AS customer_phone,
      COALESCE(b.customer_email, c.email, u.email) AS customer_email,
      COALESCE(b.customer_id, b.customer_profile_id) AS customer_id,
      COALESCE(
        ARRAY_AGG(jd.id::text) FILTER (WHERE jd.id IS NOT NULL),
        ARRAY[]::text[]
      ) AS job_day_ids
    FROM public.bookings b
    LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
    LEFT JOIN public.users u ON u.id = cp.user_id
    LEFT JOIN public.customers c ON c.id = b.customer_id
    LEFT JOIN public.job_days jd ON jd.booking_id = b.id
    WHERE b.id = ${bookingId}::uuid
      AND b.provider_profile_id = ${tenantId}::uuid
    GROUP BY b.id, b.scheduled_at, b.completed_at, b.customer_phone,
      b.customer_email, b.customer_id, b.customer_profile_id,
      c.phone, c.email, u.phone, u.email
    LIMIT 1
  `);
  const booking = rows[0];
  if (!booking) throw new JobCommunicationNotFoundError();
  return booking;
}

async function loadOutcomes(
  tenantId: string,
  bookingId: string,
  booking: BookingCommunicationRow,
): Promise<JobCommunicationOutcome[]> {
  const outcomes: JobCommunicationOutcome[] = [];

  const invite = await prisma.bookingCalendarInvite.findFirst({
    where: { tenantId, bookingId },
    select: { sentAt: true },
  });
  if (invite?.sentAt) {
    outcomes.push({
      id: "calendarInvites",
      channel: "email",
      status: "accepted",
      occurredAt: invite.sentAt,
    });
  }

  const bookingDeliveries = await prisma.bookingCommunicationDelivery.findMany({
    where: { tenantId, bookingId },
    select: {
      controlId: true,
      channel: true,
      messageId: true,
      status: true,
      reason: true,
      scheduledFor: true,
      acceptedAt: true,
      deliveredAt: true,
      updatedAt: true,
    },
  });
  const deliveryMessageIds = bookingDeliveries
    .map((delivery) => delivery.messageId)
    .filter((id): id is string => Boolean(id));
  const deliveryLedgers =
    deliveryMessageIds.length > 0
      ? await prisma.transportLedger.findMany({
          where: { tenantId, messageId: { in: deliveryMessageIds } },
          select: {
            messageId: true,
            status: true,
            failureReason: true,
            deliveredAt: true,
            createdAt: true,
          },
        })
      : [];
  const deliveryLedgerByMessageId = new Map(
    deliveryLedgers.map((ledger) => [ledger.messageId, ledger] as const),
  );

  for (const delivery of bookingDeliveries) {
    if (
      ![
        "calendarInvites",
        "appointmentConfirmations24h",
        "appointmentReminders30m",
        "statusUpdates",
        "reviewRequests",
      ].includes(delivery.controlId)
    ) {
      continue;
    }
    const ledger = delivery.messageId
      ? deliveryLedgerByMessageId.get(delivery.messageId)
      : null;
    const status = ledger ? mapTransportStatus(ledger.status) : delivery.status;
    outcomes.push({
      id: delivery.controlId as JobCommunicationProjectionItem["id"],
      channel: delivery.channel === "email" ? "email" : "text",
      status,
      occurredAt:
        ledger?.deliveredAt ??
        delivery.deliveredAt ??
        delivery.acceptedAt ??
        ledger?.createdAt ??
        delivery.updatedAt ??
        delivery.scheduledFor,
      reason: ledger?.failureReason ?? delivery.reason,
    });
  }

  // Keep pre-migration reservations visible without claiming carrier acceptance.
  const legacyConfirmation = await prisma.conversationEvent.findFirst({
    where: {
      tenantId,
      metadata: {
        path: ["appointmentConfirmationBookingId"],
        equals: bookingId,
      },
    },
    select: { createdAt: true },
    orderBy: { createdAt: "desc" },
  });
  if (
    legacyConfirmation &&
    !bookingDeliveries.some(
      (delivery) => delivery.controlId === "appointmentConfirmations24h",
    )
  ) {
    outcomes.push({
      id: "appointmentConfirmations24h",
      channel: "text",
      status: "queued",
      occurredAt: legacyConfirmation.createdAt,
      reason:
        "Historical queue reservation. Carrier acceptance was not recorded.",
    });
  }

  const exactKeys = [
    ...booking.job_day_ids.map((id) => `job-starts-soon-customer:${id}`),
    `customer-status:${bookingId}:starts_soon`,
    `customer-status:${bookingId}:on_the_way`,
    `customer-status:${bookingId}:arrived`,
    `customer-status:${bookingId}:running_late`,
    `customer-status:${bookingId}:completed`,
    `customer-status:${bookingId}:review_request`,
    ...(booking.customer_phone
      ? [
          `mark-job-status:on_my_way:${bookingId}:${booking.customer_phone}`,
          `mark-job-status:job_complete:${bookingId}:${booking.customer_phone}`,
          `review-request:${tenantId}:${bookingId}:${booking.customer_phone}`,
        ]
      : []),
  ];

  if (exactKeys.length > 0) {
    const events = await prisma.conversationEvent.findMany({
      where: {
        tenantId,
        OR: exactKeys.map((key) => ({
          metadata: { path: ["dispatchIdempotencyKey"], equals: key },
        })),
      },
      select: { metadata: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    });
    const typedEvents = events
      .map((event) => ({
        metadata: event.metadata as DispatchMetadata,
        createdAt: event.createdAt,
      }))
      .filter((event) => Boolean(event.metadata.messageId));
    const messageIds = typedEvents
      .map((event) => event.metadata.messageId)
      .filter((id): id is string => Boolean(id));
    const ledgers =
      messageIds.length > 0
        ? await prisma.transportLedger.findMany({
            where: { tenantId, messageId: { in: messageIds } },
            select: {
              messageId: true,
              status: true,
              failureReason: true,
              deliveredAt: true,
              createdAt: true,
            },
          })
        : [];
    const ledgerByMessageId = new Map(
      ledgers.map((ledger) => [ledger.messageId, ledger] as const),
    );

    for (const event of typedEvents) {
      const key = event.metadata.dispatchIdempotencyKey;
      const messageId = event.metadata.messageId;
      const controlId = key ? controlFromIdempotencyKey(key) : null;
      if (!controlId || !messageId) continue;
      const ledger = ledgerByMessageId.get(messageId);
      outcomes.push({
        id: controlId,
        channel: event.metadata.channel === "email" ? "email" : "text",
        status: mapTransportStatus(ledger?.status ?? null),
        occurredAt: ledger?.deliveredAt ?? ledger?.createdAt ?? event.createdAt,
        reason: ledger?.failureReason ?? null,
      });
    }
  }

  return outcomes;
}

export async function loadJobCommunicationProjection(
  tenantId: string,
  bookingId: string,
  now = new Date(),
): Promise<JobCommunicationProjectionItem[]> {
  const [booking, preferences, timezone] = await Promise.all([
    loadBooking(tenantId, bookingId),
    prisma.providerPreferences.findUnique({
      where: { tenantId },
      select: { channelPolicy: true, proactiveEnabled: true },
    }),
    getProviderTimezone(tenantId),
  ]);
  const reviewPolicy = readReviewPolicy(preferences?.channelPolicy);
  const [outcomes, overrides] = await Promise.all([
    loadOutcomes(tenantId, bookingId, booking),
    booking.customer_id
      ? prisma.customerCommunicationOverride.findMany({
          where: { tenantId, customerId: booking.customer_id },
          select: { controlId: true, enabled: true, bodyOverride: true },
        })
      : Promise.resolve([]),
  ]);
  const customerOverrides = Object.fromEntries(
    overrides.map((override) => [
      override.controlId,
      { enabled: override.enabled, bodyOverride: override.bodyOverride },
    ]),
  );

  return projectJobCommunications({
    scheduledAt: booking.scheduled_at,
    timezone,
    completedAt: booking.completed_at,
    paidAt: booking.paid_at,
    customerPhone: booking.customer_phone,
    customerEmail: booking.customer_email,
    channelPolicy: preferences?.channelPolicy,
    customerOverrides,
    proactiveEnabled: preferences?.proactiveEnabled ?? false,
    // The per-job checkbox decides. With an invoice, its saved flag is the
    // choice; before one exists, the provider's checkbox default applies.
    automaticReviewEnabled: booking.has_invoice
      ? booking.request_review_on_paid === true
      : resolveReviewAskDefault(reviewPolicy),
    reviewDelayMinutes: reviewPolicy.delayMinutes,
    now,
    outcomes,
  });
}

/** Save per-customer tri-state overrides after tenant-scoped booking lookup. */
export async function updateJobCommunicationOverrides(
  tenantId: string,
  bookingId: string,
  overrides: Partial<
    Record<
      CustomerCommunicationControlId,
      boolean | null | { enabled: boolean; bodyOverride?: string | null }
    >
  >,
): Promise<JobCommunicationProjectionItem[]> {
  const booking = await loadBooking(tenantId, bookingId);
  if (!booking.customer_id) {
    throw new JobCommunicationNotFoundError();
  }

  const operations = Object.entries(overrides).map(([controlId, override]) => {
    const where = {
      tenantId,
      customerId: booking.customer_id!,
      controlId,
    };
    if (override === null) {
      return prisma.customerCommunicationOverride.deleteMany({ where });
    }
    if (typeof override === "boolean") {
      return prisma.customerCommunicationOverride.upsert({
        where: { tenantId_customerId_controlId: where },
        update: { enabled: override },
        create: { ...where, enabled: override },
      });
    }
    return prisma.customerCommunicationOverride.upsert({
      where: {
        tenantId_customerId_controlId: where,
      },
      update: {
        enabled: override.enabled,
        bodyOverride: override.bodyOverride?.trim() || null,
      },
      create: {
        ...where,
        enabled: override.enabled,
        bodyOverride: override.bodyOverride?.trim() || null,
      },
    });
  });
  await prisma.$transaction(operations);

  return loadJobCommunicationProjection(tenantId, bookingId);
}

export async function previewJobCommunications(
  tenantId: string,
  input: {
    scheduledAt: Date;
    customerPhone?: string | null;
    customerEmail?: string | null;
  },
  now = new Date(),
): Promise<JobCommunicationProjectionItem[]> {
  const [preferences, timezone] = await Promise.all([
    prisma.providerPreferences.findUnique({
      where: { tenantId },
      select: { channelPolicy: true, proactiveEnabled: true },
    }),
    getProviderTimezone(tenantId),
  ]);
  const reviewPolicy = readReviewPolicy(preferences?.channelPolicy);

  return projectJobCommunications({
    ...input,
    timezone,
    channelPolicy: preferences?.channelPolicy,
    proactiveEnabled: preferences?.proactiveEnabled ?? false,
    automaticReviewEnabled: resolveReviewAskDefault(reviewPolicy),
    reviewDelayMinutes: reviewPolicy.delayMinutes,
    now,
  });
}
