import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { describeInvoiceRefund, invoiceRefundState } from "@/lib/provider/invoice-refund";
import { findJobDetails, type JobDetail } from "@/lib/provider/job-detail";
import {
  formatBookingWallClock,
  getProviderTimezone,
  getZonedParts,
} from "@/lib/scheduling/timezone";
import { DONE_BOOKING_STATUSES } from "@/lib/provider/booking-status";
import { card } from "@/lib/tools/shared/card";
import { cardText, loadCardLanguage, type CardLanguage } from "@/lib/tools/shared/card-copy";
import type { RecordCard } from "@/lib/tools/shared/card-payload";
import { cardClock, cardDay } from "@/lib/tools/shared/card-format";
import { formatToolFailed } from "@/lib/tools/shared/format-tool-result";
import { toolResultWithUi, type ToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

const DONE = DONE_BOOKING_STATUSES;
const UNPAID_SENT = new Set(["sent", "viewed", "overdue"]);

function dollars(cents: number): string {
  return cents % 100 === 0
    ? `$${(cents / 100).toLocaleString("en-US")}`
    : `$${(cents / 100).toFixed(2)}`;
}

/** Booking times are wall-clock digits in UTC fields; read them as UTC. */
function dayLabel(d: Date): string {
  return d.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function shortDate(d: Date): string {
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** The provider's "now" as wall-clock digits in a UTC Date, to compare with booking times. */
export function wallClockNow(now: Date, timezone: string): Date {
  const p = getZonedParts(now, timezone);
  return new Date(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute));
}

/**
 * What the owner most likely needs to do next on this job, in order. Each
 * line names the tool that does it so the model offers a real action.
 */
export function jobNextSteps(job: JobDetail, wallNow: Date, timezone = "UTC"): string[] {
  const steps: string[] = [];
  const name = job.customerName?.split(" ")[0] || "the customer";

  if (job.status === "quote" || job.status === "requested") {
    steps.push(
      job.status === "requested"
        ? "It's a booking request waiting on the owner. Ask if they want to accept it."
        : `It's still a quote${job.quoteStatus ? ` (${job.quoteStatus})` : ""}. Offer to follow up or schedule it.`,
    );
    return steps;
  }

  if (!DONE.has(job.status)) {
    if (job.status === "in_progress") {
      steps.push(`Work is in progress. When it's finished, mark it done (mark_job_status job_complete, bookingId ${job.id}).`);
    } else if (job.scheduledAt.getTime() < wallNow.getTime()) {
      steps.push(
        `The visit time has passed but the job isn't marked done. Ask if it's finished, then mark it done (mark_job_status job_complete, bookingId ${job.id}).`,
      );
    } else {
      if (job.crewNames.length === 0) {
        steps.push("No crew on it. Offer to assign someone (assign_crew_to_job), or confirm the owner is doing it.");
      }
      steps.push(`Upcoming. Offer an on-my-way text to ${name} that day (mark_job_status on_my_way, bookingId ${job.id}).`);
    }
    if (job.priceCents == null) {
      steps.push("No price on the job yet. Ask what it costs and set it (update_job_price).");
    }
    return steps;
  }

  // Finished: money first, then the review.
  const inv = job.invoice;
  if (!inv) {
    steps.push(
      job.priceCents != null
        ? `No invoice yet. Offer to draft one for ${dollars(job.priceCents)} (draft_invoice with bookingId ${job.id}, line "${job.serviceName ?? "Service"}").`
        : "No invoice and no price on the job. Ask what to charge, then draft the invoice (draft_invoice with bookingId).",
    );
  } else if (inv.status === "draft") {
    steps.push(
      `Invoice ${inv.number} for ${dollars(inv.totalCents)} is drafted but not sent. Offer to send it (send_invoice, token ${inv.token}).`,
    );
  } else if (UNPAID_SENT.has(inv.status)) {
    steps.push(
      `Invoice ${inv.number} for ${dollars(inv.totalCents)} was sent${inv.sentAt ? ` ${shortDate(inv.sentAt)}` : ""} and isn't paid. Offer to send a reminder (send_payment_reminder), or record a payment they collected (record_payment).`,
    );
  } else if (inv.status === "paid") {
    const refund = describeInvoiceRefund(inv, timezone);
    steps.push(
      refund
        ? `Paid${inv.paidAt ? ` ${shortDate(inv.paidAt)}` : ""}, then ${refund}. Nothing owed. If the owner asks whether it was refunded, the answer is yes.`
        : `Paid${inv.paidAt ? ` ${shortDate(inv.paidAt)}` : ""}. Nothing owed.`,
    );
  }

  if (job.reviewRating != null) {
    steps.push(`${name} left a ${job.reviewRating}-star review.`);
  } else if (job.reviewRequestedAt) {
    steps.push(`Review requested ${shortDate(job.reviewRequestedAt)}; no review yet.`);
  } else {
    steps.push(`No review request yet. Offer one (send_review_request).`);
  }
  return steps;
}

export function formatJobDetail(job: JobDetail, wallNow: Date, timezone = "UTC"): string {
  const lines = [
    `${job.customerName ?? "Customer"} · ${job.serviceName ?? "Job"} · ${dayLabel(job.scheduledAt)} ${formatBookingWallClock(job.scheduledAt)}`,
    `Status: ${DONE.has(job.status) ? "done" : job.status}${job.priceCents != null ? ` · Price ${dollars(job.priceCents)}` : " · No price set"}`,
  ];
  if (job.address) lines.push(`Address: ${job.address}`);
  if (job.customerPhone) lines.push(`Phone: ${job.customerPhone}`);
  lines.push(`Crew: ${job.crewNames.length > 0 ? job.crewNames.join(", ") : "none"}`);
  if (job.invoice) {
    const refund = describeInvoiceRefund(job.invoice, timezone);
    lines.push(
      `Invoice: ${job.invoice.number} ${job.invoice.status} ${dollars(job.invoice.totalCents)}` +
        (refund ? `, ${refund}` : ""),
    );
  }
  lines.push(`[job: ${job.id}]`);
  lines.push("Next:");
  for (const step of jobNextSteps(job, wallNow, timezone)) lines.push(`- ${step}`);
  return lines.join("\n");
}

/** The job as a record card: who, what, when and where, its state and price. */
export function buildJobRecordCard(
  job: JobDetail,
  wallNow: Date,
  language: CardLanguage = "en",
): RecordCard | null {
  const when = `${cardDay(job.scheduledAt, wallNow, language)}, ${cardClock(job.scheduledAt, language)}`;
  const paid = job.invoice?.status === "paid";
  const refund = job.invoice ? invoiceRefundState(job.invoice) : "none";
  const text = (key: Parameters<typeof cardText>[1]) => cardText(language, key);
  const state: { status: string; statusTone: RecordCard["statusTone"] } = paid && refund !== "none"
    ? {
        status: text(refund === "full" ? "statusRefunded" : "statusPartlyRefunded"),
        statusTone: "neutral",
      }
    : paid
    ? { status: text("doneAndPaid"), statusTone: "positive" }
    : DONE.has(job.status)
      ? { status: text("done"), statusTone: "positive" }
      : job.status === "in_progress"
        ? { status: text("inProgress"), statusTone: "strong" }
        : job.status === "quote" || job.status === "requested"
          ? { status: text(job.status === "quote" ? "quote" : "requested"), statusTone: "neutral" }
          : { status: text("scheduled"), statusTone: "neutral" };
  const who = job.customerName?.trim() || undefined;
  return card("record", {
    entity: "job",
    id: job.id,
    title: job.serviceName?.trim() || text("job"),
    customerName: who,
    subtitle: [when, job.address?.trim()].filter(Boolean).join(", "),
    ...state,
    amountCents: job.priceCents ?? undefined,
    quickReply: {
      label: text("whatsNextLabel"),
      prompt: who
        ? cardText(language, "whatsNextPrompt", { name: who })
        : text("whatsNextThisPrompt"),
    },
  });
}

export const getJobDetail = createTool({
  name: "get_job_detail",
  description:
    "One job's full state and what to do next: status, price, address, crew, invoice (drafted, sent, paid, refunded with amount and date), " +
    "and review request, with suggested next steps. Includes jobs already done today or earlier. " +
    "Call FIRST whenever the owner asks about a specific job ('help me with Bryce's job', 'what's next on the Tran job', " +
    "'did I invoice the Turley job?'), before lookup_customer or get_upcoming_bookings. " +
    "Pass customerName and, when they named a day, date as YYYY-MM-DD. Lead your reply with the job they mean, " +
    "then offer the first next step as something you can do now.",
  parameters: z.object({
    customerName: z.string().describe("Whose job, as the owner said it"),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe("The job's calendar day, YYYY-MM-DD, when the owner named one"),
  }),
  handler: async ({ customerName, date }): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    try {
      const [jobs, timezone, language] = await Promise.all([
        findJobDetails({ tenantId: ctx.tenantId, customerName, date: date ?? null }),
        getProviderTimezone(ctx.tenantId),
        loadCardLanguage(ctx.tenantId, ctx.conversationId),
      ]);
      if (jobs.length === 0) {
        return date
          ? `No job for ${customerName} on ${date}. Try without the date, or check the name.`
          : `No jobs for ${customerName}. Check the name, or look them up with lookup_customer.`;
      }
      const wallNow = wallClockNow(new Date(), timezone);
      const [first, ...others] = jobs;
      const out = [formatJobDetail(first!, wallNow, timezone)];
      if (others.length > 0) {
        out.push(
          "",
          `Other jobs for ${customerName}: ` +
            others
              .map((j) => `${shortDate(j.scheduledAt)} ${j.serviceName ?? "job"} (${DONE.has(j.status) ? "done" : j.status})`)
              .join("; ") +
            ". If they meant one of these, call again with its date.",
        );
      }
      return toolResultWithUi(out.join("\n"), buildJobRecordCard(first!, wallNow, language));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return formatToolFailed(`could not load ${customerName}'s job (${reason})`);
    }
  },
});
