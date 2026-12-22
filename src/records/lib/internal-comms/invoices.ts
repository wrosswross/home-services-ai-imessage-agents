// Invoices written for the messaging side. Village numbers every
// invoice (VLG- from ProviderProfile.nextInvoiceNumber) and every change edits
// the one open invoice instead of making another. Nothing here contacts a
// customer.
import { z } from "zod";

import {
  AUTOPAY_CHARGING_VOID_MESSAGE,
  isAutopayChargeInFlight,
} from "@/records/lib/autopay/charge-pending";
import { markInvoicePaid, OFF_PLATFORM_PAYMENT_METHODS } from "@/records/lib/invoices/mark-invoice-paid";
import {
  createInvoiceForUser,
  editOpenInvoiceForProvider,
  findOpenInvoiceTarget,
} from "@/records/lib/invoices/write";
import { prisma } from "@/records/lib/prisma";
import { resolveQuickBooksItemsForCancelledInvoice } from "@/records/lib/quickbooks/cancelled-invoice";
import { queueQuickBooksSync } from "@/records/lib/quickbooks/queue";
import type { RouteResult } from "@/records/lib/server/route-result";
import { invoiceLineItemSchema } from "@/records/lib/validations/invoice";
import { cleanCustomerName, ensureCustomerForTenant } from "@/records/lib/internal-comms/customers";
import {
  contractError,
  contractResult,
  DRAFTED_VIA_VINNY,
  firstIssue,
  type InternalTenant,
} from "@/records/lib/internal-comms/route";

const lineItemsSchema = z.array(invoiceLineItemSchema).min(1, "At least one line item is required");
const dueAtSchema = z
  .string()
  .nullable()
  .refine((v) => v == null || v === "" || !Number.isNaN(Date.parse(v)), {
    message: "Invalid due date",
  });

export const upsertInvoiceBodySchema = z.object({
  bookingId: z.string().uuid().optional(),
  customerId: z.string().uuid().optional(),
  customerName: z.string().trim().min(1).max(200),
  customerEmail: z.string().trim().email().max(255).optional(),
  customerPhone: z.string().trim().max(20).optional(),
  customerAddress: z.string().trim().max(500).optional(),
  lineItems: lineItemsSchema,
  notes: z.string().max(2000).nullable().optional(),
  dueAt: dueAtSchema.optional(),
  /** The owner said "new", "another" or "separate". */
  forceNew: z.boolean().optional(),
  /** The quote this bills, when it came from one. */
  quoteId: z.string().uuid().optional(),
});

export const patchInvoiceBodySchema = z
  .object({
    lineItems: lineItemsSchema.optional(),
    tipCents: z.number().int().min(0).optional(),
    notes: z.string().max(2000).nullable().optional(),
    dueAt: dueAtSchema.optional(),
    customerName: z.string().trim().min(1).max(200).optional(),
    customerEmail: z.string().trim().email().max(255).nullable().optional(),
    customerPhone: z.string().trim().max(20).nullable().optional(),
  })
  .refine((d) => Object.values(d).some((value) => value !== undefined), {
    message: "Nothing to change",
  });

export const voidInvoiceBodySchema = z.object({
  reason: z.string().trim().min(1).max(300),
});

export const markPaidBodySchema = z.object({
  invoiceId: z.string().uuid(),
  allowPreparedReceipt: z.boolean().optional(),
  tipCents: z.number().int().min(0).optional(),
  /** Record payment on a draft that was never sent. */
  recordOnDraft: z.boolean().optional(),
  paymentMethod: z.enum(OFF_PLATFORM_PAYMENT_METHODS).optional(),
});

export async function loadInvoiceSummary(providerProfileId: string, invoiceId: string) {
  const invoice = await prisma.invoice.findFirst({
    where: { id: invoiceId, providerProfileId },
    select: {
      id: true,
      invoiceNumber: true,
      status: true,
      subtotalCents: true,
      serviceFeeCents: true,
      totalCents: true,
      tipCents: true,
      paymentSource: true,
      customerId: true,
      customerName: true,
      bookingId: true,
      token: true,
      notes: true,
      dueAt: true,
      createdAt: true,
      sentAt: true,
      paidAt: true,
      lineItems: {
        orderBy: { sortOrder: "asc" },
        select: {
          name: true,
          type: true,
          unitPriceCents: true,
          quantity: true,
          lineTotalCents: true,
        },
      },
    },
  });
  if (!invoice) return null;
  return {
    ...invoice,
    publicPath: `/invoices/${invoice.token}`,
    dueAt: invoice.dueAt?.toISOString() ?? null,
    createdAt: invoice.createdAt.toISOString(),
    sentAt: invoice.sentAt?.toISOString() ?? null,
    paidAt: invoice.paidAt?.toISOString() ?? null,
  };
}

type InvoiceSummary = NonNullable<Awaited<ReturnType<typeof loadInvoiceSummary>>>;

function candidateSummary(invoice: InvoiceSummary) {
  return {
    id: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    status: invoice.status,
    totalCents: invoice.totalCents,
    bookingId: invoice.bookingId,
    createdAt: invoice.createdAt,
    serviceNames: invoice.lineItems.map((item) => item.name),
  };
}

/** POST /api/internal/comms/invoices/upsert */
export async function upsertInvoiceForTenant(
  tenant: InternalTenant,
  raw: unknown,
  opts: { draftedVia?: string } = {},
): Promise<RouteResult> {
  const parsed = upsertInvoiceBodySchema.safeParse(raw);
  if (!parsed.success) return contractError("invalid", firstIssue(parsed.error.issues), 400);
  const data = parsed.data;

  let bookingCustomerId: string | null = null;
  if (data.bookingId) {
    const booking = await prisma.booking.findFirst({
      where: { id: data.bookingId, providerProfileId: tenant.providerProfileId },
      select: { customerId: true },
    });
    if (!booking) return contractError("not_found", "Job not found", 404);
    bookingCustomerId = booking.customerId;
  }

  const customer = await ensureCustomerForTenant({
    providerProfileId: tenant.providerProfileId,
    customerId: data.customerId ?? bookingCustomerId,
    name: data.customerName,
    phone: data.customerPhone,
    email: data.customerEmail,
    addressLine1: data.customerAddress,
    ...(opts.draftedVia ? { draftedVia: opts.draftedVia } : {}),
  });
  if (!customer.ok) return contractError("not_found", "Customer not found", 404);
  const customerName = customer.name;

  if (!data.forceNew) {
    const target = await findOpenInvoiceTarget({
      providerProfileId: tenant.providerProfileId,
      bookingId: data.bookingId,
      customerId: customer.customerId,
      customerName,
      lineItems: data.lineItems,
    });

    if (target.kind === "ask") {
      const candidates = (
        await Promise.all(
          target.invoiceIds.map((id) => loadInvoiceSummary(tenant.providerProfileId, id)),
        )
      ).filter((row): row is InvoiceSummary => row !== null);
      return contractError(
        "needs_choice",
        "This customer has an open invoice. Edit it, or send forceNew for a separate one",
        409,
        { candidates: candidates.map(candidateSummary) },
      );
    }

    if (target.kind === "edit") {
      const edited = await editOpenInvoiceForProvider(tenant.providerProfileId, target.invoiceId, {
        lineItems: data.lineItems,
        ...(data.notes !== undefined ? { notes: data.notes } : {}),
        ...(data.dueAt !== undefined ? { dueAt: data.dueAt } : {}),
        customerName,
        ...(data.customerEmail ? { customerEmail: data.customerEmail } : {}),
        ...(data.customerPhone ? { customerPhone: data.customerPhone } : {}),
        customerId: customer.customerId,
        ...(data.bookingId ? { bookingId: data.bookingId } : {}),
      });
      if (!edited.ok) return contractError(edited.code, edited.error, edited.status);
      const invoice = await loadInvoiceSummary(tenant.providerProfileId, edited.invoiceId);
      if (!invoice) return contractError("failed", "The invoice was not saved", 502);
      return contractResult({
        action: "updated",
        changed: edited.changed,
        invoice,
        customerNotified: null,
      });
    }
  }

  const created = await createInvoiceForUser(
    tenant.userId,
    {
      customerName,
      customerId: customer.customerId,
      ...(data.customerEmail ? { customerEmail: data.customerEmail } : {}),
      ...(data.customerPhone ? { customerPhone: data.customerPhone } : {}),
      ...(data.customerAddress ? { customerAddress: data.customerAddress } : {}),
      ...(data.bookingId ? { bookingId: data.bookingId } : {}),
      ...(data.quoteId ? { quoteId: data.quoteId } : {}),
      lineItems: data.lineItems,
      ...(data.notes !== undefined ? { notes: data.notes } : {}),
      ...(data.dueAt !== undefined ? { dueAt: data.dueAt } : {}),
    },
    { draftedVia: opts.draftedVia ?? DRAFTED_VIA_VINNY },
  );

  const createdId = typeof created.body.id === "string" ? created.body.id : null;
  if (!createdId) {
    const error =
      typeof created.body.error === "string" ? created.body.error : "Could not create the invoice";
    if (created.status === 403) return contractError("plan_limit", error, 403);
    if (created.status === 404) return contractError("not_found", error, 404);
    if (created.status >= 500) return contractError("failed", error, 502);
    return contractError("invalid", error, 400);
  }

  const invoice = await loadInvoiceSummary(tenant.providerProfileId, createdId);
  if (!invoice) return contractError("failed", "The invoice was not saved", 502);
  // Past the Free cap the draft is still saved; it counts when it is sent.
  const warnings = created.status === 403 ? ["document_cap_reached"] : [];
  return contractResult({ action: "created", invoice, warnings, customerNotified: null }, 201);
}

/** PATCH /api/internal/comms/invoices/:id (B3: corrections edit in place). */
export async function patchInvoiceForTenant(
  tenant: InternalTenant,
  invoiceId: string,
  raw: unknown,
): Promise<RouteResult> {
  const parsed = patchInvoiceBodySchema.safeParse(raw);
  if (!parsed.success) return contractError("invalid", firstIssue(parsed.error.issues), 400);

  const before = await loadInvoiceSummary(tenant.providerProfileId, invoiceId);
  if (!before) return contractError("not_found", "Invoice not found", 404);

  const edited = await editOpenInvoiceForProvider(tenant.providerProfileId, invoiceId, {
    ...parsed.data,
    ...(parsed.data.customerName
      ? { customerName: cleanCustomerName(parsed.data.customerName) }
      : {}),
  });
  if (!edited.ok) return contractError(edited.code, edited.error, edited.status);

  const after = await loadInvoiceSummary(tenant.providerProfileId, invoiceId);
  if (!after) return contractError("failed", "The invoice was not saved", 502);
  return contractResult({
    changed: edited.changed,
    before: {
      totalCents: before.totalCents,
      tipCents: before.tipCents,
      lineItems: before.lineItems,
    },
    invoice: after,
    customerNotified: null,
  });
}

/** POST /api/internal/comms/invoices/:id/void: cancel a duplicate, with a reason. */
export async function voidInvoiceForTenant(
  tenant: InternalTenant,
  invoiceId: string,
  raw: unknown,
  opts: { draftedVia?: string } = {},
): Promise<RouteResult> {
  const parsed = voidInvoiceBodySchema.safeParse(raw);
  if (!parsed.success) return contractError("invalid", firstIssue(parsed.error.issues), 400);

  const invoice = await prisma.invoice.findFirst({
    where: { id: invoiceId, providerProfileId: tenant.providerProfileId },
    select: {
      id: true,
      status: true,
      invoiceNumber: true,
      paidAt: true,
      autopayStatus: true,
      autopayNextAttemptAt: true,
      // Carries the unconfirmed / Charge card markers isAutopayChargeInFlight reads.
      autopayLastDeclineCode: true,
      stripePaymentIntentId: true,
    },
  });
  if (!invoice) return contractError("not_found", "Invoice not found", 404);
  if (invoice.status === "paid") {
    return contractError("unsupported", "A paid invoice can't be voided", 409);
  }
  // A charge already sent to Stripe can't be called back by a void.
  if (isAutopayChargeInFlight(invoice)) {
    return contractError("unsupported", AUTOPAY_CHARGING_VOID_MESSAGE, 409);
  }

  const previousStatus = invoice.status;
  const voided = previousStatus !== "cancelled";
  if (voided) {
    await prisma.$transaction([
      prisma.invoice.update({ where: { id: invoice.id }, data: { status: "cancelled" } }),
      // The reason stays provider-side: invoice notes print on the customer's copy.
      prisma.auditLog.create({
        data: {
          actorUserId: tenant.userId,
          action: "invoice.voided_via_comms",
          targetType: "invoice",
          targetId: invoice.id,
          metadata: {
            reason: parsed.data.reason,
            invoiceNumber: invoice.invoiceNumber,
            previousStatus,
            via: opts.draftedVia ?? DRAFTED_VIA_VINNY,
          },
        },
      }),
    ]);
  }

  // Its QuickBooks Needs You items close, and a sent invoice already in
  // QuickBooks is voided there. Neither throws.
  if (voided) {
    await resolveQuickBooksItemsForCancelledInvoice(tenant.providerProfileId, invoice.id);
    await queueQuickBooksSync(tenant.providerProfileId, "invoice_voided");
  }
  const summary = await loadInvoiceSummary(tenant.providerProfileId, invoice.id);
  return contractResult({
    voided,
    reason: parsed.data.reason,
    invoice: summary,
    customerNotified: null,
  });
}

/** POST /api/internal/comms/invoices/mark-paid */
export async function markInvoicePaidForTenant(
  tenant: InternalTenant,
  raw: unknown,
): Promise<RouteResult> {
  const parsed = markPaidBodySchema.safeParse(raw);
  if (!parsed.success) return contractError("invalid", firstIssue(parsed.error.issues), 400);

  const result = await markInvoicePaid({
    invoiceId: parsed.data.invoiceId,
    providerProfileId: tenant.providerProfileId,
    allowPreparedReceipt: parsed.data.allowPreparedReceipt,
    ...(parsed.data.tipCents !== undefined ? { tipCents: parsed.data.tipCents } : {}),
    ...(parsed.data.recordOnDraft ? { recordOnDraft: true } : {}),
    ...(parsed.data.paymentMethod ? { paymentMethod: parsed.data.paymentMethod } : {}),
  });
  if (!result.ok) {
    const code =
      result.code === "not_found"
        ? "not_found"
        : result.code === "invalid"
          ? "invalid"
          : "unsupported";
    // `error` + `code` keep the pre-contract mark-paid response readable.
    return contractError(code, result.error, result.status);
  }

  const invoice = await loadInvoiceSummary(tenant.providerProfileId, parsed.data.invoiceId);
  return contractResult({ invoice, customerNotified: null });
}
