// "I don't see it on my calendar" is answered from the record,
// not with "pull to refresh". A live job with no job day never reaches the
// calendar; this repairs it through Village and says so.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { formatWallClock } from "@/lib/calendar/job-ask";
import { requireCtx } from "@/lib/context";
import { logger } from "@/lib/logger";
import { formatRecordResult } from "@/lib/tools/shared/record-result";
import { getJobVisibility, repairJobVisibility } from "@/lib/village/records-client";

export const checkCalendarVisibility = createTool({
  name: "check_calendar_visibility",
  description:
    "When the owner says a job is missing from their calendar, check that job's record and fix it if it is broken. " +
    "Pass the bookingId from an earlier result or get_job_detail. " +
    "Never suggest refreshing the app or checking filters before running this.",
  parameters: z.object({
    bookingId: z.string().uuid().describe("The job's booking id"),
  }),
  handler: async (input): Promise<string> => {
    const ctx = requireCtx();
    const seen = await getJobVisibility(ctx.tenantId, input.bookingId);
    if (!seen.ok) {
      return formatRecordResult({
        ok: false,
        summary: `Could not check that job: ${seen.error}`,
        record: null,
        customerNotified: null,
      });
    }

    const job = seen.job;
    const when = formatWallClock(job.scheduledAt);
    if (job.calendarVisible) {
      return formatRecordResult({
        ok: true,
        summary: `${job.customerName ?? "The"} job (${job.serviceName}, ${when}) is on the calendar. The record is fine.`,
        record: { bookingId: job.bookingId, when, calendarVisible: true, repaired: false },
        customerNotified: null,
        next: "Tell the owner the date and time it is on; if they still don't see it, ask which day they are looking at.",
      });
    }
    if (job.reason === "cancelled") {
      return formatRecordResult({
        ok: true,
        summary: `That job (${when}) was cancelled, so it is not on the calendar.`,
        record: { bookingId: job.bookingId, when, calendarVisible: false, reason: "cancelled" },
        customerNotified: null,
        next: "Tell the owner it was cancelled and offer to book it again.",
      });
    }

    const repaired = await repairJobVisibility(ctx.tenantId, input.bookingId);
    if (!repaired.ok || !repaired.job.calendarVisible) {
      // The daily check-in reads this (spec Monitoring M1).
      logger.error("check_calendar_visibility.repair_failed", {
        tenantId: ctx.tenantId,
        bookingId: input.bookingId,
      });
      return formatRecordResult({
        ok: false,
        summary: "The job is saved but not showing on the calendar, and the fix did not take.",
        record: { bookingId: job.bookingId, when, calendarVisible: false },
        customerNotified: null,
        next:
          "Tell the owner plainly it is still not showing because of a problem on our side. " +
          "Do not say anyone was told or that it is fixed.",
      });
    }
    return formatRecordResult({
      ok: true,
      summary: `Found it: the job wasn't showing because of a glitch on our side. It's fixed and on the calendar for ${when}.`,
      record: { bookingId: job.bookingId, when, calendarVisible: true, repaired: true },
      customerNotified: null,
      next: "Say it was a glitch on our side, that it is fixed, and when it is.",
    });
  },
});
