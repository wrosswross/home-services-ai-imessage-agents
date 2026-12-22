// Inngest consumers for the records side's booking lifecycle events
//. The app emits comms/booking.created | .rescheduled | .cancelled
// whenever a provider creates, moves, or cancels a job from the web dashboard;
// these functions turn each into an AgentMail calendar invite (.ics) for the
// customer. All invite state (UID/sequence) lives in
// comms.booking_calendar_invites: see booking-invite-dispatch.ts.
//
// Concurrency is keyed by bookingId so a rapid create -> reschedule -> cancel
// for the same booking is serialized and the SEQUENCE stays monotonic.

import { inngest } from "@/lib/inngest";
import { logger } from "@/lib/logger";
import { dispatchBookingCreatedConfirmationSms } from "@/lib/calendar/booking-created-confirmation-sms";
import {
  dispatchBookingCreated,
  dispatchBookingRescheduled,
  dispatchBookingCancelled,
  type BookingLifecycleEventData,
  type BookingRescheduledEventData,
} from "@/lib/calendar/booking-invite-dispatch";

export const bookingInviteCreated = inngest.createFunction(
  {
    id: "booking-invite-created",
    retries: 3,
    concurrency: [{ key: "event.data.bookingId", limit: 1 }],
  },
  { event: "comms/booking.created" },
  async ({ event, step }) => {
    const data = event.data as BookingLifecycleEventData;
    const result = await step.run("send-booking-invite", () =>
      dispatchBookingCreated(data),
    );
    const sms = await step.run("send-booking-confirmation-sms", () =>
      dispatchBookingCreatedConfirmationSms(data),
    );
    logger.info("booking_invite.created_result", {
      bookingId: data.bookingId,
      result,
      sms,
    });
    return { invite: result, sms };
  },
);

export const bookingInviteRescheduled = inngest.createFunction(
  {
    id: "booking-invite-rescheduled",
    retries: 3,
    concurrency: [{ key: "event.data.bookingId", limit: 1 }],
  },
  { event: "comms/booking.rescheduled" },
  async ({ event, step }) => {
    const data = event.data as BookingRescheduledEventData;
    const result = await step.run("send-booking-update", () =>
      dispatchBookingRescheduled(data),
    );
    logger.info("booking_invite.rescheduled_result", {
      bookingId: data.bookingId,
      result,
    });
    return result;
  },
);

export const bookingInviteCancelled = inngest.createFunction(
  {
    id: "booking-invite-cancelled",
    retries: 3,
    concurrency: [{ key: "event.data.bookingId", limit: 1 }],
  },
  { event: "comms/booking.cancelled" },
  async ({ event, step }) => {
    const data = event.data as BookingLifecycleEventData;
    const result = await step.run("send-booking-cancel", () =>
      dispatchBookingCancelled(data),
    );
    logger.info("booking_invite.cancelled_result", {
      bookingId: data.bookingId,
      result,
    });
    return result;
  },
);
