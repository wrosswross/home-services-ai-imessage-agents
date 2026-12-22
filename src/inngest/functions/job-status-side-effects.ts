// After mark_job_status writes the booking, this function does the slow
// follow-through: customer SMS, calendar invite/cancel, completion email + PDF.
// The tool already returned the crew/provider ack.

import { Prisma } from "@prisma/client";

import { inngest } from "@/lib/inngest";
import { isImportedRecord, loadBookingProvenance } from "@/lib/import/is-imported-record";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { sendOutboundEmail } from "@/lib/channels/agentmail/outbound";
import { deliverCustomerSms } from "@/lib/delivery/deliver-customer-sms";
import {
  composeCompletedSms,
  composeOnTheWaySms,
  customerStatusIdempotencyKey,
} from "@/lib/delivery/customer-status-sms";
import { resolveCustomerCommunicationForBooking } from "@/lib/provider/customer-communication-overrides";
import { buildDocumentPdfFilename } from "@/lib/documents/document-delivery";
import { renderInvoicePdfByToken } from "@/lib/documents/render-pdf";
import * as providerData from "@/lib/provider/provider-data";
import {
  sendBookingInvite,
  sendBookingCancel,
} from "@/lib/calendar/job-calendar";
import { formatJobAddress } from "@/lib/address/format-job-address";
import { appleMapsLinkForAddress } from "@/lib/delivery/booking-location";
import { resolveBookingServiceLabel } from "@/lib/scheduling/booking-service-label";
import { formatCustomerAppointment } from "@/lib/scheduling/format-customer-appointment";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import type { JobStatusSideEffectsEvent } from "@/lib/tools/provider/mark-job-status";

export type { JobStatusSideEffectsEvent };

/** Customer SMS for on_my_way / job_complete. Same gates as the old tool path. */
export async function notifyCustomerOfJobStatus(
  data: Pick<
    JobStatusSideEffectsEvent,
    "tenantId" | "bookingId" | "transition" | "customerPhone"
  >,
): Promise<{ sent: boolean; reason?: string }> {
  if (data.transition !== "on_my_way" && data.transition !== "job_complete") {
    return { sent: false, reason: "not_a_status_sms" };
  }
  if (!data.customerPhone) {
    return { sent: false, reason: "no_phone" };
  }

  const preferences = await prisma.providerPreferences.findUnique({
    where: { tenantId: data.tenantId },
    select: { channelPolicy: true },
  });
  const statusCommunication = await resolveCustomerCommunicationForBooking({
    tenantId: data.tenantId,
    bookingId: data.bookingId,
    channelPolicy: preferences?.channelPolicy,
    controlId: "statusUpdates",
  });

  const snapshot = await providerData.getProviderSnapshot(data.tenantId);
  const businessName = snapshot?.businessName ?? "Your provider";
  const eventKind = data.transition === "on_my_way" ? "on_the_way" : "completed";
  const body =
    eventKind === "on_the_way"
      ? composeOnTheWaySms({
          businessName,
          bodyOverride: statusCommunication.bodyOverride,
        })
      : composeCompletedSms({
          businessName,
          bodyOverride: statusCommunication.bodyOverride,
        });

  const sendResult = await deliverCustomerSms({
    tenantId: data.tenantId,
    phoneE164: data.customerPhone,
    body,
    idempotencyKey: customerStatusIdempotencyKey(data.bookingId, eventKind),
    eventKind,
    messageType: "statusUpdates",
    bookingId: data.bookingId,
  });
  return sendResult.ok
    ? { sent: true }
    : { sent: false, reason: sendResult.reason };
}

export async function sendJobCompletionEmail(
  tenantId: string,
  bookingId: string,
  transitionResult: {
    customerFirstName: string | null;
    customerPhone: string | null;
  },
) {
  const booking = await prisma.$queryRaw<
    Array<{
      customer_profile_id: string | null;
      scheduled_at: string;
      address_line_1: string;
      address_line_2: string | null;
      city: string;
      state: string;
      zip: string;
      custom_service_name: string | null;
      provider_service_name: string | null;
      service_category_name: string | null;
    }>
  >(Prisma.sql`
    SELECT b.customer_profile_id,
           b.scheduled_at::text,
           b.address_line_1,
           b.address_line_2,
           b.city,
           b.state,
           b.zip,
           b.custom_service_name,
           ps.name AS provider_service_name,
           sc.name AS service_category_name
    FROM public.bookings b
    LEFT JOIN public.provider_services ps ON ps.id = b.provider_service_id
    LEFT JOIN public.service_offerings so ON so.id = b.service_offering_id
    LEFT JOIN public.service_categories sc ON sc.id = so.service_category_id
    WHERE b.id = ${bookingId}::uuid
      AND b.provider_profile_id = ${tenantId}::uuid
    LIMIT 1
  `);

  if (booking.length === 0 || !booking[0]!.customer_profile_id) return;

  const bk = booking[0]!;

  const customerRows = await prisma.$queryRaw<
    Array<{
      email: string | null;
      first_name: string | null;
      last_name: string | null;
      user_id: string | null;
    }>
  >(Prisma.sql`
    SELECT u.email, u.first_name, u.last_name, u.id AS user_id
    FROM public.customer_profiles cp
    JOIN public.users u ON u.id = cp.user_id
    WHERE cp.id = ${bk.customer_profile_id}::uuid
    LIMIT 1
  `);

  const customer = customerRows[0];
  if (!customer?.email) return;

  const snapshot = await providerData.getProviderSnapshot(tenantId);
  const businessName = snapshot?.businessName ?? "Your provider";

  let notesText = "";
  if (customer.user_id) {
    const notes = await prisma.$queryRaw<Array<{ note: string }>>(Prisma.sql`
      SELECT note FROM public.client_notes
      WHERE provider_profile_id = ${tenantId}::uuid
        AND customer_user_id = ${customer.user_id}::uuid
      LIMIT 1
    `);
    if (notes.length > 0 && notes[0]!.note) {
      notesText = notes[0]!.note;
    }
  }

  const customerFullName = [customer.first_name, customer.last_name]
    .filter(Boolean)
    .join(" ");

  type InvoiceRow = {
    id: string;
    token: string;
    invoice_number: string;
    customer_name: string;
  };

  let invoiceRow: InvoiceRow | null = null;
  if (customerFullName) {
    const invoiceRows = await prisma.$queryRaw<InvoiceRow[]>(Prisma.sql`
      SELECT i.id, i.token, i.invoice_number, i.customer_name
      FROM public.invoices i
      WHERE i.provider_profile_id = ${tenantId}::uuid
        AND i.customer_name ILIKE ${customerFullName}
      ORDER BY i.created_at DESC LIMIT 1
    `);
    if (invoiceRows.length > 0) {
      invoiceRow = invoiceRows[0]!;
    }
  }

  const customerFirstName =
    transitionResult.customerFirstName ?? customer.first_name ?? "there";
  const serviceName =
    resolveBookingServiceLabel({
      customServiceName: bk.custom_service_name,
      providerServiceName: bk.provider_service_name,
      categoryName: bk.service_category_name,
    }) ?? "service";
  const timezone = await getProviderTimezone(tenantId, bk.state);
  const scheduledDate = formatCustomerAppointment(bk.scheduled_at, {
    timezone,
  });

  let body = `Hi ${customerFirstName},\n\n`;
  body += `Your ${serviceName} service has been completed.\n\n`;
  body += `Service details:\n`;
  body += `- Provider: ${businessName}\n`;
  body += `- Date: ${scheduledDate}\n`;
  const location = formatJobAddress({
    line1: bk.address_line_1,
    line2: bk.address_line_2,
    city: bk.city,
    state: bk.state,
    zip: bk.zip,
  });
  const maps = appleMapsLinkForAddress(location);
  body += `- Location: ${location}${maps ? ` ${maps}` : ""}\n`;

  if (notesText) {
    body += `\nWork notes:\n${notesText}\n`;
  }

  if (invoiceRow) {
    body += `\nAn invoice is attached for your reference.\n`;
  }

  body += `\nThank you for choosing ${businessName}. If you have any questions or concerns about the work, please reply to this email.\n\n`;
  body += `Best,\n${businessName}`;

  const attachments: Array<{
    filename: string;
    content: Buffer;
    contentType: string;
  }> = [];
  if (invoiceRow) {
    try {
      const rendered = await renderInvoicePdfByToken(invoiceRow.token);
      if (rendered) {
        attachments.push({
          filename: buildDocumentPdfFilename({
            businessName,
            customerName: invoiceRow.customer_name,
          }),
          content: rendered.buffer,
          contentType: "application/pdf",
        });
      }
    } catch (err) {
      logger.warn("job_status_side_effects.invoice_pdf_render_failed", {
        err: String(err),
      });
    }
  }

  const reportSend = await sendOutboundEmail({
    tenantId,
    toEmail: customer.email,
    toName: customerFullName || undefined,
    subject: `Your ${serviceName} with ${businessName} is complete`,
    bodyText: body,
    attachments: attachments.length > 0 ? attachments : undefined,
    ccProviderEmail: true,
    trigger: "job_completion_report",
    messageType: "jobCompletionReport",
    bookingId,
  });

  if (reportSend.status !== "sent" && reportSend.status !== "queued") {
    logger.warn("job_status_side_effects.completion_email_not_sent", {
      tenantId,
      status: reportSend.status,
      reason: reportSend.reason,
    });
  }
}

export async function runJobStatusSideEffects(
  data: JobStatusSideEffectsEvent,
): Promise<void> {
  const { tenantId, bookingId, transition, conversationId } = data;

  // Imported history stays silent. Imports write bookings without emitting
  // this event, so this only fires if something later moves an imported job.
  if (isImportedRecord(await loadBookingProvenance(tenantId, bookingId).catch(() => null))) {
    logger.info("job_status_side_effects.skipped_imported", { tenantId, bookingId, transition });
    return;
  }

  try {
    await notifyCustomerOfJobStatus(data);
  } catch (err) {
    logger.warn("job_status_side_effects.customer_notify_failed", {
      err: String(err),
      bookingId,
      transition,
    });
  }

  // Invite on travel, and on Start if they skipped On my way.
  if (transition === "on_my_way" || transition === "job_start") {
    try {
      await sendBookingInvite({
        tenantId,
        conversationId,
        bookingId,
      });
    } catch (err) {
      logger.warn("job_status_side_effects.calendar_invite_failed", {
        err: String(err),
      });
    }
  }

  if (transition === "on_my_way") {
    inngest
      .send({
        name: "comms/booking.confirmed",
        data: { bookingId, providerProfileId: tenantId },
      })
      .catch((err) => {
        logger.warn("job_status_side_effects.booking_confirmed_emit_failed", {
          err: String(err),
        });
      });
  }

  if (transition === "job_complete") {
    try {
      await sendJobCompletionEmail(tenantId, bookingId, {
        customerFirstName: data.customerFirstName,
        customerPhone: data.customerPhone,
      });
    } catch (err) {
      logger.warn("job_status_side_effects.completion_email_failed", {
        err: String(err),
      });
    }

    inngest
      .send({
        name: "comms/job.completed",
        data: { bookingId, providerProfileId: tenantId },
      })
      .catch((err) => {
        logger.warn("job_status_side_effects.job_completed_emit_failed", {
          err: String(err),
        });
      });
  }

  if (transition === "job_cancel") {
    try {
      await sendBookingCancel({
        tenantId,
        conversationId,
        bookingId,
      });
    } catch (err) {
      logger.warn("job_status_side_effects.calendar_cancel_failed", {
        err: String(err),
      });
    }
  }
}

export const jobStatusSideEffects = inngest.createFunction(
  { id: "job-status-side-effects", retries: 3 },
  { event: "comms/job.status-side-effects" },
  async ({ event, step }) => {
    const data = event.data as JobStatusSideEffectsEvent;
    await step.run("run-side-effects", async () => {
      await runJobStatusSideEffects(data);
    });
    return { ok: true, bookingId: data.bookingId, transition: data.transition };
  },
);
