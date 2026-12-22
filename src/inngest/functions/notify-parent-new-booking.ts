// notify-parent-new-booking: fires when a booking is confirmed for a minor
// provider and notifies all active linked parents via Blooio SMS.
//
// Two notification types:
//   1. New job scheduled: always sent when there are active parent links.
//   2. New customer detected: sent additionally when this booking's customer
//      has no prior non-cancelled bookings with this provider.
//
// Notification bodies include city only. NOT the full street address.
// The full address is available conversationally via get_minor_next_job.
//
// Event: comms/booking.confirmed
//   data.bookingId: string (UUID)
//   data.providerProfileId: string (UUID: same as tenantId for this provider)

import { Prisma } from "@prisma/client";

import { inngest } from "@/lib/inngest";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import * as parentData from "@/lib/parent/parent-data";

type BookingContext = {
  id: string;
  /** ISO string: Date objects are lost through Inngest's JSON step boundary. */
  scheduledAt: string;
  customerProfileId: string | null;
  city: string;
  state: string;
  serviceCategoryName: string | null;
  providerFirstName: string | null;
};

type ParentLink = {
  parentPhone: string | null;
  parentFirstName: string | null;
};

export const notifyParentNewBooking = inngest.createFunction(
  { id: "notify-parent-new-booking", retries: 2 },
  { event: "comms/booking.confirmed" },
  async ({ event, step }) => {
    const { bookingId, providerProfileId } = event.data as {
      bookingId: string;
      providerProfileId: string;
    };

    // ── Step 1: Load booking + parent links + sending endpoint ───────────────
    const context = await step.run("load-context", async () => {
      const [bookingRows, linkRows, endpointAddress] = await Promise.all([
        // Booking with service category and provider first name.
        prisma.$queryRaw<Array<{
          id: string;
          scheduled_at: Date;
          customer_profile_id: string | null;
          city: string;
          state: string;
          service_category_name: string | null;
          provider_first_name: string | null;
        }>>(Prisma.sql`
          SELECT
            b.id,
            b.scheduled_at,
            b.customer_profile_id,
            b.city,
            b.state,
            sc.name   AS service_category_name,
            u.first_name AS provider_first_name
          FROM public.bookings b
          LEFT JOIN public.service_offerings so ON so.id = b.service_offering_id
          LEFT JOIN public.service_categories sc ON sc.id = so.service_category_id
          JOIN public.provider_profiles pp ON pp.id = b.provider_profile_id
          JOIN public.users u ON u.id = pp.user_id
          WHERE b.id = ${bookingId}::uuid
            AND b.provider_profile_id = ${providerProfileId}::uuid
          LIMIT 1
        `),

        // Active ProviderParentLinks for this provider, with the parent actor's phone.
        prisma.$queryRaw<Array<{
          parent_phone: string | null;
          parent_first_name: string | null;
        }>>(Prisma.sql`
          SELECT
            a.phone_e164  AS parent_phone,
            a.first_name  AS parent_first_name
          FROM comms.provider_parent_links ppl
          JOIN comms.actors a ON a.id = ppl.parent_actor_id
          WHERE ppl.provider_profile_id = ${providerProfileId}::uuid
            AND ppl.active = true
        `),

        // Village's sending number for this provider (dedicated or shared switchboard).
        getSmsSenderAddress(providerProfileId),
      ]);

      const booking = bookingRows[0];
      return {
        booking: booking
          ? ({
              id: booking.id,
              scheduledAt: new Date(booking.scheduled_at).toISOString(),
              customerProfileId: booking.customer_profile_id,
              city: booking.city,
              state: booking.state,
              serviceCategoryName: booking.service_category_name,
              providerFirstName: booking.provider_first_name,
            } satisfies BookingContext)
          : null,
        parentLinks: linkRows.map((r) => ({
          parentPhone: r.parent_phone,
          parentFirstName: r.parent_first_name,
        } satisfies ParentLink)),
        endpointAddress,
      };
    });

    // Skip when there is nothing to notify about.
    if (!context.booking || context.parentLinks.length === 0 || !context.endpointAddress) {
      return { skipped: true, reason: !context.booking ? "booking_not_found" : !context.endpointAddress ? "no_endpoint" : "no_parent_links" };
    }

    const { booking, parentLinks, endpointAddress } = context;

    // ── Step 2: Detect new customer ──────────────────────────────────────────
    const isNew = await step.run("check-new-customer", async () => {
      if (!booking.customerProfileId) return false;
      return parentData.isNewCustomer(
        providerProfileId,
        booking.customerProfileId,
        booking.id,
      );
    });

    // ── Step 3: Send notifications ───────────────────────────────────────────
    await step.run("send-notifications", async () => {
      const providerName = booking.providerFirstName ?? "your provider";
      const serviceLabel = booking.serviceCategoryName ?? "service";
      // Stored wall-clock slot: read its UTC calendar day, not the server zone.
      const scheduledDate = new Date(booking.scheduledAt).toLocaleDateString("en-US", {
        timeZone: "UTC",
        weekday: "short",
        month: "short",
        day: "numeric",
      });

      for (const link of parentLinks) {
        const parentPhone = link.parentPhone;
        if (!parentPhone) continue;

        const greeting = link.parentFirstName ? `Hey ${link.parentFirstName}, ` : "Heads up — ";

        const jobMsg =
          `${greeting}${providerName} has a new ${serviceLabel} job scheduled for ` +
          `${scheduledDate} in ${booking.city}. Text me if you'd like more details.`;

        await blooioAdapter
          .send({
            fromPhoneE164: endpointAddress,
            toPhoneE164: parentPhone,
            body: jobMsg,
          })
          .catch((err) => {
            logger.warn("notify_parent.send_failed", { err: String(err), parentPhone });
          });

        if (isNew) {
          const newCustomerMsg =
            `Heads up — ${providerName}'s job on ${scheduledDate} is with a new customer ` +
            `in ${booking.city}. First time working with them.`;

          await blooioAdapter
            .send({
              fromPhoneE164: endpointAddress,
              toPhoneE164: parentPhone,
              body: newCustomerMsg,
            })
            .catch((err) => {
              logger.warn("notify_parent.new_customer_send_failed", {
                err: String(err),
                parentPhone,
              });
            });
        }
      }
    });

    return { notified: parentLinks.length, isNewCustomer: isNew };
  },
);
