// Claude connector tools that change a job or invoice after it exists.
//
// Vinny (the messaging side) and the connector make and change the same records,
// so both go through the same functions (src/lib/internal-comms/*,
// src/lib/jobs/cancel-job.ts): one place decides one-invoice-per-job,
// unusual times, duplicates, fixed-time locks and voids. Before this file the
// connector could create a job but not move or cancel it, and draft an
// invoice but not void it or mark it paid.
//
// None of these message the customer. Sends go through prepare_send /
// confirm_send, where the owner approves each one.

import { z } from "zod";

import {
  markInvoicePaidForTenant,
  patchInvoiceForTenant,
  voidInvoiceForTenant,
} from "@/records/lib/internal-comms/invoices";
import { updateJobForTenant } from "@/records/lib/internal-comms/jobs";
import { withdrawQuoteForTenant } from "@/records/lib/internal-comms/quotes";
import { setPaymentNoteForTenant } from "@/records/lib/internal-comms/payment-note";
import type { InternalTenant } from "@/records/lib/internal-comms/route";
import { OFF_PLATFORM_PAYMENT_METHODS } from "@/records/lib/invoices/mark-invoice-paid";
import { cancelJobForProvider } from "@/records/lib/jobs/cancel-job";
import type { McpContext } from "@/records/lib/mcp/auth";
import { mcpError, mcpSuccess } from "@/records/lib/mcp/respond";
import {
  absoluteUrl,
  draftedViaLabel,
  requireWriteScope,
  PLANS_PATH,
  withIdempotency,
} from "@/records/lib/mcp/write-support";
import { prisma } from "@/records/lib/prisma";
import type { RouteResult } from "@/records/lib/server/route-result";

const requestId = z
  .string()
  .min(8)
  .max(100)
  .optional()
  .describe(
    "Optional unique id for this request. Retrying with the same requestId returns the first result instead of doing it twice.",
  );

/** The connector's caller as the shared functions expect it. */
export async function tenantOf(ctx: McpContext): Promise<InternalTenant> {
  let timezone = ctx.timezone;
  if (timezone === undefined) {
    const profile = await prisma.providerProfile.findUnique({
      where: { id: ctx.providerProfileId },
      select: { timezone: true },
    });
    timezone = profile?.timezone ?? null;
  }
  return {
    providerProfileId: ctx.providerProfileId,
    userId: ctx.userId,
    timezone: timezone ?? null,
  };
}

/**
 * A shared function's result as a connector result. The questions the
 * function asks (an odd time, a likely duplicate, which invoice) come back
 * as errors that tell Claude to ask the owner and what to send on yes.
 */
export function contractToMcp(
  result: RouteResult,
  onOk: (
    body: Record<string, unknown>,
  ) => ReturnType<typeof mcpSuccess> | ReturnType<typeof mcpError>,
) {
  const body = result.body;
  if (result.status >= 200 && result.status < 300) return onOk(body);
  const error = typeof body.error === "string" ? body.error : "Village could not save that.";
  switch (body.code) {
    case "needs_confirmation":
      return mcpError(
        "Nothing was saved. Check these with the owner first, then call again with confirmUnusual: true if they say it's right.",
        { issues: body.issues },
      );
    case "possible_duplicate":
      return mcpError(
        "Nothing was saved. This customer already has a job near that time. Ask the owner whether this is a second job; on yes call again with confirmDuplicate: true.",
        { existing: body.existing },
      );
    case "needs_choice":
      return mcpError(
        "Nothing was saved. This customer has open invoices this could belong to. Ask the owner which one to change (update_draft with its id), or call again with forceNew: true for a separate invoice.",
        { candidates: body.candidates },
      );
    case "fixed_time_locked":
      return mcpError(
        `${error} Nothing was changed. Ask the owner to check with the customer first; on their yes call again with customerAgreed: true.`,
      );
    case "plan_limit":
      return mcpError(error, { plansUrl: absoluteUrl(PLANS_PATH) });
    default:
      return mcpError(error, { status: result.status });
  }
}

/** The shared invoice summary's link, as the owner's preview link. */
function withOwnerLink(invoice: unknown): unknown {
  if (!invoice || typeof invoice !== "object") return invoice;
  const row = invoice as Record<string, unknown>;
  return typeof row.publicPath === "string"
    ? { ...row, publicPath: `${row.publicPath}?preview=1` }
    : row;
}

/* ------------------------------------------------------------------- jobs */

export const updateJobInputSchema = {
  jobId: z.string().uuid().describe("The job's id, from list_jobs or create_job."),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("New date, YYYY-MM-DD, in the provider's timezone. Send startTime with it."),
  startTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional()
    .describe("New start time, 24-hour HH:MM, in the provider's timezone. Send date with it."),
  durationMin: z.number().int().min(15).max(1440).optional(),
  priceCents: z.number().int().min(0).optional().describe("New price in cents."),
  serviceId: z.string().uuid().optional().describe("Service id from list_services."),
  customServiceName: z.string().min(1).max(100).optional(),
  address: z
    .object({
      line1: z.string().max(200).optional(),
      line2: z.string().max(200).optional(),
      city: z.string().max(100).optional(),
      state: z.string().max(20).optional(),
      zip: z
        .string()
        .regex(/^\d{5}$/)
        .optional(),
    })
    .optional(),
  confirmUnusual: z
    .boolean()
    .optional()
    .describe("true only after the owner confirmed an odd time or length this tool asked about"),
  customerAgreed: z
    .boolean()
    .optional()
    .describe("true only after the customer agreed to move a time they picked themselves"),
  requestId,
};

export async function updateJob(
  ctx: McpContext,
  args: z.infer<z.ZodObject<typeof updateJobInputSchema>>,
) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;
  if (Boolean(args.date) !== Boolean(args.startTime)) {
    return mcpError("To move a job send both date and startTime.");
  }
  return withIdempotency(ctx, "update_job", args.requestId, async () => {
    const result = await updateJobForTenant(await tenantOf(ctx), args.jobId, {
      // Wall-clock digits, as the calendar stores them.
      ...(args.date && args.startTime
        ? { scheduledAt: `${args.date}T${args.startTime}:00.000Z` }
        : {}),
      ...(args.durationMin !== undefined ? { durationMin: args.durationMin } : {}),
      ...(args.priceCents !== undefined ? { priceCents: args.priceCents } : {}),
      ...(args.serviceId ? { providerServiceId: args.serviceId } : {}),
      ...(args.customServiceName && !args.serviceId
        ? { customServiceName: args.customServiceName }
        : {}),
      ...(args.address ? { address: args.address } : {}),
      ...(args.confirmUnusual ? { confirmUnusual: true } : {}),
      ...(args.customerAgreed ? { acceptedConsent: true } : {}),
    });
    return contractToMcp(result, (body) => {
      ctx.audit = { entityType: "job", entityId: args.jobId };
      const changed = Array.isArray(body.changed) ? (body.changed as string[]) : [];
      return mcpSuccess({
        summary:
          changed.length > 0
            ? `Updated the job (${changed.join(", ")}). The customer has not been told.`
            : "Nothing changed on the job.",
        jobId: args.jobId,
        before: body.before,
        after: body.after,
        changed,
        calendarVisible: body.calendarVisible,
        customerNotified: false,
      });
    });
  });
}

export const cancelJobInputSchema = {
  jobId: z.string().uuid().describe("The job's id, from list_jobs or create_job."),
  requestId,
};

export async function cancelJob(
  ctx: McpContext,
  args: z.infer<z.ZodObject<typeof cancelJobInputSchema>>,
) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;
  return withIdempotency(ctx, "cancel_job", args.requestId, async () => {
    const result = await cancelJobForProvider(ctx.providerProfileId, args.jobId, {
      notifyCustomer: false,
    });
    if (!result.ok) return mcpError(result.error, { status: result.status });
    ctx.audit = { entityType: "job", entityId: args.jobId };
    return mcpSuccess({
      summary: result.alreadyCancelled
        ? "That job was already cancelled."
        : "Cancelled the job. The customer has not been told; tell the owner so they can let them know.",
      jobId: args.jobId,
      cancelled: true,
      customerNotified: false,
    });
  });
}

/* --------------------------------------------------------------- invoices */

export const voidInvoiceInputSchema = {
  invoiceId: z
    .string()
    .uuid()
    .describe("The invoice to cancel, from list_invoices or get_invoice."),
  reason: z
    .string()
    .min(1)
    .max(300)
    .describe("Why, for the owner's records (e.g. 'duplicate of VLG-0034')."),
  requestId,
};

export async function voidInvoice(
  ctx: McpContext,
  args: z.infer<z.ZodObject<typeof voidInvoiceInputSchema>>,
) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;
  return withIdempotency(ctx, "void_invoice", args.requestId, async () => {
    const result = await voidInvoiceForTenant(
      await tenantOf(ctx),
      args.invoiceId,
      { reason: args.reason },
      { draftedVia: draftedViaLabel(ctx) },
    );
    return contractToMcp(result, (body) => {
      ctx.audit = { entityType: "invoice", entityId: args.invoiceId };
      return mcpSuccess({
        summary: body.voided
          ? "Voided the invoice. Its link now says it was withdrawn; any text already sent can't be unsent."
          : "That invoice was already voided.",
        invoiceId: args.invoiceId,
        invoice: withOwnerLink(body.invoice),
        customerNotified: false,
      });
    });
  });
}

export const recordPaymentInputSchema = {
  invoiceId: z
    .string()
    .uuid()
    .describe("The invoice that was paid, from list_invoices or get_invoice."),
  tipCents: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Tip in cents, when the owner mentions one."),
  paymentMethod: z
    .enum(OFF_PLATFORM_PAYMENT_METHODS)
    .optional()
    .describe("How they paid, when the owner says."),
  requestId,
};

export async function recordPayment(
  ctx: McpContext,
  args: z.infer<z.ZodObject<typeof recordPaymentInputSchema>>,
) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;
  return withIdempotency(ctx, "record_payment", args.requestId, async () => {
    const result = await markInvoicePaidForTenant(await tenantOf(ctx), {
      invoiceId: args.invoiceId,
      // A draft that was paid in person is recorded as paid without sending it.
      recordOnDraft: true,
      ...(args.tipCents !== undefined ? { tipCents: args.tipCents } : {}),
      ...(args.paymentMethod ? { paymentMethod: args.paymentMethod } : {}),
    });
    return contractToMcp(result, (body) => {
      ctx.audit = { entityType: "invoice", entityId: args.invoiceId };
      return mcpSuccess({
        summary:
          "Marked the invoice paid. Nothing was sent to the customer; if it had gone out, its link now shows paid. A draft stays unsent.",
        invoiceId: args.invoiceId,
        invoice: withOwnerLink(body.invoice),
      });
    });
  });
}

export const setPaymentNoteInputSchema = {
  note: z
    .string()
    .max(280)
    .describe(
      "How customers pay when not by card, as they should read it: 'Venmo @tobin', 'cash at the job'. Empty clears it.",
    ),
};

export async function setPaymentNote(
  ctx: McpContext,
  args: z.infer<z.ZodObject<typeof setPaymentNoteInputSchema>>,
) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;
  const result = await setPaymentNoteForTenant(await tenantOf(ctx), { note: args.note });
  return contractToMcp(result, (body) => {
    ctx.audit = { entityType: "provider_profile", entityId: ctx.providerProfileId };
    return mcpSuccess({
      summary: body.note
        ? `Saved. Invoices and reminders show "${String(body.note)}" while card payments aren't set up.`
        : "Cleared the payment note.",
      note: body.note,
      cardPaymentsReady: body.cardPaymentsReady,
    });
  });
}

/* ----------------------------------------------------------------- quotes */

export const withdrawQuoteInputSchema = {
  quoteId: z.string().uuid().describe("The quote to take back, from list_quotes or get_quote."),
  reason: z
    .string()
    .min(1)
    .max(300)
    .describe("Why, for the owner's records (e.g. 'wrong price, new quote coming')."),
  requestId,
};

export async function withdrawQuote(
  ctx: McpContext,
  args: z.infer<z.ZodObject<typeof withdrawQuoteInputSchema>>,
) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;
  return withIdempotency(ctx, "withdraw_quote", args.requestId, async () => {
    const result = await withdrawQuoteForTenant(
      await tenantOf(ctx),
      args.quoteId,
      { reason: args.reason },
      { draftedVia: draftedViaLabel(ctx) },
    );
    return contractToMcp(result, (body) => {
      ctx.audit = { entityType: "quote", entityId: args.quoteId };
      return mcpSuccess({
        summary: body.withdrawn
          ? "Withdrew the quote. Its link now says it was withdrawn and it can't be accepted. The customer was not messaged."
          : "That quote was already withdrawn.",
        quoteId: args.quoteId,
        quote: withOwnerLink(body.quote),
        customerNotified: false,
      });
    });
  });
}

/* -------------------------------------------------- invoice edits (any open) */

export const invoiceEditFields = {
  tipCents: z.number().int().min(0).optional().describe("Invoices only. Tip in cents."),
};

/** update_draft for an invoice: open invoices (sent ones too) edit in place. */
export async function editInvoice(
  ctx: McpContext,
  invoiceId: string,
  body: Record<string, unknown>,
) {
  const result = await patchInvoiceForTenant(await tenantOf(ctx), invoiceId, body);
  return contractToMcp(result, (res) => {
    ctx.audit = { entityType: "invoice", entityId: invoiceId };
    const changed = Array.isArray(res.changed) ? (res.changed as string[]) : [];
    const invoice = (res.invoice ?? {}) as { status?: string };
    const sent = invoice.status && invoice.status !== "draft";
    return mcpSuccess({
      summary: sent
        ? `Updated the invoice in place (${changed.join(", ") || "no changes"}). Same number and link; nothing was re-sent. Offer to send the update with prepare_send.`
        : `Updated the draft invoice (${changed.join(", ") || "no changes"}). It has not been sent.`,
      id: invoiceId,
      kind: "invoice",
      changed,
      invoice: withOwnerLink(res.invoice),
    });
  });
}
