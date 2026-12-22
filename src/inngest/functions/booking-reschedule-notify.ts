// Dashboard reschedule fan-out: the calendar-invite consumer only emails the
// customer a .ics UPDATE. Operator + crew SMS (and durable schedule_change
// events) used to live only on the agent reschedule path. This handler shares
// the agent idempotency key so retries / dual paths cannot double-text.

import { Prisma } from "@prisma/client";

import type { BookingRescheduledEventData } from "@/lib/calendar/booking-invite-dispatch";
import { notifyScheduleChange } from "@/lib/calendar/notify-schedule-change";
import { notifyCustomerBooking } from "@/lib/delivery/notify-customer-booking";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { inngest } from "@/lib/inngest";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { formatCustomerAppointment } from "@/lib/scheduling/format-customer-appointment";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { isSameWallClockDay } from "@/lib/scheduling/wall-clock";

export const bookingRescheduleNotify = inngest.createFunction(
  {
    id: "booking-reschedule-notify",
    retries: 3,
    concurrency: [{ key: "event.data.bookingId", limit: 1 }],
  },
  { event: "comms/booking.rescheduled" },
  async ({ event, step }) => {
    const data = event.data as BookingRescheduledEventData;
    const tenantId = data.providerProfileId;
    const timezone = await step.run("resolve-provider-timezone", () =>
      getProviderTimezone(tenantId, data.address?.state),
    );
    const when = formatCustomerAppointment(data.scheduledAt, { timezone });
    const serviceLabel = data.service?.trim() || "job";
    const summary = `${serviceLabel} was moved to ${when} (dashboard update).`;

    // Same key as agent reschedule-success so a dual path cannot double-fire.
    const idempotencyKey = `reschedule-success:${data.bookingId}:${data.scheduledAt}`;

    const notifyResult = await step.run("notify-provider-and-crew", () =>
      notifyScheduleChange({
        tenantId,
        bookingId: data.bookingId,
        kind: "reschedule",
        summary,
        idempotencyKey,
        ...(data.skipProviderNotice === true ? { skipProvider: true } : {}),
      }),
    );

    // Customer email+ics already ships from bookingInviteRescheduled. Add a
    // plain-language SMS accompaniment for same-day time moves when we have a
    // phone (notifyCustomerBooking is the existing booking-notice path).
    let customerSms: unknown = { skipped: "no_previous_scheduled_at" };
    if (data.previousScheduledAt) {
      customerSms = await step.run("notify-customer-same-day-sms", async () => {
        // Both values are stored wall-clock slots: compare their calendar days
        // directly instead of shifting them through the provider zone.
        if (!isSameWallClockDay(data.previousScheduledAt!, data.scheduledAt)) {
          return { skipped: "not_same_day" as const };
        }

        const rows = await prisma.$queryRaw<Array<{ phone: string | null }>>(Prisma.sql`
          SELECT customer_phone AS phone
          FROM public.bookings
          WHERE id = ${data.bookingId}::uuid
          LIMIT 1
        `);
        const phone = rows[0]?.phone ? tryNormalizePhone(rows[0].phone) : null;
        if (!phone) return { skipped: "no_customer_phone" as const };

        return notifyCustomerBooking({
          tenantId,
          phoneE164: phone,
          body:
            `Your ${serviceLabel} has been moved to ${when}. ` +
            `An updated calendar invite was also sent if we have your email.`,
          idempotencyKey: `reschedule-customer-sms:${data.bookingId}:${data.scheduledAt}`,
          kind: "booking_updated",
          bookingId: data.bookingId,
          slot: new Date(data.scheduledAt).toISOString(),
        });
      });
    }

    logger.info("booking_reschedule_notify.result", {
      bookingId: data.bookingId,
      notifyResult,
      customerSms,
    });

    return { notifyResult, customerSms };
  },
);
