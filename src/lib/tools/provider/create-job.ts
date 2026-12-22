// Put a job on the owner's calendar. Village writes
// the booking, its first job day and the CRM link in one go and never tells
// the customer; whether to invite them is a separate step (send_calendar_invite).

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { describeJobAsk } from "@/lib/calendar/job-ask";
import { requireCtx } from "@/lib/context";
import { prisma } from "@/lib/prisma";
import { resolveCustomerMessageEnabled } from "@/lib/provider/customer-communication-policy";
import { getProviderSnapshot } from "@/lib/provider/provider-data";
import { formatCustomerAppointmentInstant } from "@/lib/scheduling/format-customer-appointment";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { instantToWallClock, wallClockToInstant } from "@/lib/scheduling/wall-clock";
import { describeSettingBlock, settingBlockNotice } from "@/lib/settings/setting-notice";
import { formatRecordResult } from "@/lib/tools/shared/record-result";
import {
  createJob as createVillageJob,
  readExistingJob,
  readIssues,
  recordsIdempotencyKey,
  resolveCustomer,
  type CreateJobInput,
} from "@/lib/village/records-client";

/** "Georgia Whitfield or Gloria Trujillo?". */
export function askWhichCustomer(names: string[]): string {
  const list =
    names.length <= 2
      ? names.join(" or ")
      : `${names.slice(0, -1).join(", ")}, or ${names[names.length - 1]}`;
  return (
    "ASK FIRST: nothing was booked. More than one saved customer matches that name. " +
    `Ask the owner one short question: "${list}?" Then call again with the customerId of the one they mean.`
  );
}

async function customerInvitesOn(tenantId: string): Promise<boolean> {
  const prefs = await prisma.providerPreferences
    .findUnique({ where: { tenantId }, select: { channelPolicy: true } })
    .catch(() => null);
  return resolveCustomerMessageEnabled(prefs?.channelPolicy ?? null, "calendarInvites");
}

export const createJobTool = createTool({
  name: "create_job",
  description:
    "Put a job on the owner's Village calendar (\"add a job for Georgia tomorrow 10am, moving help\"). " +
    "Always lands on the calendar, whatever the customer message settings. Does NOT notify the customer: " +
    "the result says whether customer invites are on; offer to send one with send_calendar_invite and its bookingId. " +
    "Several jobs in one request: call once per job, then reply once. " +
    "When the result starts with ASK FIRST, nothing was booked: ask the owner that one question, then call again.",
  parameters: z.object({
    customerName: z.string().describe("The customer's name as the owner said it"),
    customerId: z
      .string()
      .uuid()
      .optional()
      .describe("The saved customer's id, when an earlier result listed it"),
    customerPhone: z.string().optional(),
    customerEmail: z.string().email().optional(),
    service: z.string().describe("The work in the owner's words, e.g. 'moving help'"),
    startIso: z
      .string()
      .describe("Start with timezone offset, e.g. '2026-11-11T10:00:00-05:00'"),
    durationMinutes: z.number().int().min(15).max(1440).optional().describe("Defaults to the service's length"),
    priceCents: z.number().int().min(0).optional().describe("Job price in CENTS, e.g. $250 -> 25000"),
    address: z.string().optional().describe("Street address of the job"),
    notes: z.string().optional(),
    confirmUnusual: z
      .boolean()
      .optional()
      .describe("true only after the owner confirmed the odd time, date or length an ASK FIRST result asked about"),
    confirmDuplicate: z
      .boolean()
      .optional()
      .describe("true only after the owner said to add this next to the customer's other job that day"),
  }),
  handler: async (input): Promise<string> => {
    const ctx = requireCtx();
    const snapshot = await getProviderSnapshot(ctx.tenantId);
    const timezone = await getProviderTimezone(ctx.tenantId, snapshot?.state ?? null);
    // Village stores the provider's clock face in UTC digits. A start with
    // no offset ("2026-11-11T10:00") is already that clock face; reading it as
    // UTC would shift the job by the zone's offset.
    const raw = input.startIso.trim();
    const hasOffset = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(raw);
    const start = hasOffset ? new Date(raw) : wallClockToInstant(`${raw.slice(0, 19)}Z`, timezone);
    if (Number.isNaN(start.getTime())) {
      return "I need the start as a date and time, e.g. 2026-11-11T10:00:00-05:00.";
    }
    const scheduledAt = instantToWallClock(start, timezone).toISOString();

    let customerId = input.customerId;
    if (!customerId) {
      const resolved = await resolveCustomer({
        tenantId: ctx.tenantId,
        name: input.customerName,
        phone: input.customerPhone,
        email: input.customerEmail,
      });
      if (resolved.ok) {
        if (resolved.resolution.result === "match") customerId = resolved.resolution.customer.id;
        if (resolved.resolution.result === "candidates") {
          return askWhichCustomer(resolved.resolution.candidates.map((c) => c.name));
        }
      }
      // A failed lookup is not a reason to stop: Village matches by contact again on create.
    }

    const body: CreateJobInput = {
      customerName: input.customerName,
      ...(customerId ? { customerId } : {}),
      ...(input.customerPhone ? { customerPhone: input.customerPhone } : {}),
      ...(input.customerEmail ? { customerEmail: input.customerEmail } : {}),
      serviceText: input.service,
      scheduledAt,
      ...(input.durationMinutes ? { durationMin: input.durationMinutes } : {}),
      ...(input.priceCents !== undefined ? { priceCents: input.priceCents } : {}),
      ...(input.notes?.trim() ? { customerNotes: input.notes.trim().slice(0, 1000) } : {}),
      ...(input.address?.trim() ? { address: { line1: input.address.trim().slice(0, 200) } } : {}),
      ...(input.confirmUnusual ? { confirmUnusual: true } : {}),
      ...(input.confirmDuplicate ? { confirmDuplicate: true } : {}),
    };

    const res = await createVillageJob(
      ctx.tenantId,
      body,
      recordsIdempotencyKey("jobs.create", { conversationId: ctx.conversationId, ...body }),
    );

    if (!res.ok) {
      if (res.code === "needs_confirmation" || res.code === "possible_duplicate") {
        return describeJobAsk({
          code: res.code,
          issues: readIssues(res.body),
          existing: readExistingJob(res.body),
          timezone,
          requestedAt: scheduledAt,
        });
      }
      if (res.code === "unreachable" || res.code === "in_progress" || res.code === "bad_reply") {
        // Village may have saved it before the reply was lost.
        return formatRecordResult({
          ok: false,
          summary: `Village did not confirm the job (${res.error}). It may or may not be on the calendar.`,
          record: null,
          customerNotified: null,
          next: "Check get_upcoming_bookings for this customer before trying again; do not tell the owner it is booked or that it failed.",
        });
      }
      return formatRecordResult({
        ok: false,
        summary: `The job was not added: ${res.error}`,
        record: null,
        customerNotified: null,
        next: "Tell the owner it is not on the calendar and what you need to try again.",
      });
    }

    const job = res.job;
    const invitesOn = await customerInvitesOn(ctx.tenantId);
    const when = formatCustomerAppointmentInstant(start.toISOString(), { timezone });
    // Explain the setting once per thread per week, with the day it changed.
    const notice = invitesOn
      ? null
      : await settingBlockNotice({
          tenantId: ctx.tenantId,
          conversationId: ctx.conversationId,
          setting: "calendarInvites",
          timezone,
        });

    return formatRecordResult({
      ok: true,
      summary:
        `Added ${job.customerName ?? input.customerName}, ${job.serviceName}, ${when}` +
        `${job.durationMin ? ` (${job.durationMin} min)` : ""}` +
        `${job.priceCents ? `, $${(job.priceCents / 100).toFixed(job.priceCents % 100 ? 2 : 0)}` : ""}. ` +
        (job.calendarVisible ? "It is on the calendar." : "It was saved but is NOT showing on the calendar yet."),
      record: {
        bookingId: job.bookingId,
        customerId: job.customerId,
        customerName: job.customerName,
        serviceName: job.serviceName,
        serviceMatch: job.serviceMatch,
        when,
        durationMin: job.durationMin,
        priceCents: job.priceCents,
        calendarVisible: job.calendarVisible,
        customerInvitesOn: invitesOn,
      },
      customerNotified: null,
      ...(invitesOn ? {} : { blockedBy: "customer_invites_off" }),
      warnings: job.serviceMatch === "custom" ? ["service_not_on_menu"] : [],
      next: invitesOn
        ? "Reply once with what was added. The customer has not been told; offer to send them an invite (send_calendar_invite with this bookingId)."
        : "Reply once with what was added. " +
          describeSettingBlock({
            notice: notice!,
            settingLabel: "customer invites",
            what: "added the job",
            sendThisOne: `call send_calendar_invite with bookingId ${job.bookingId} and sendThisOne: true`,
          }),
    });
  },
});
