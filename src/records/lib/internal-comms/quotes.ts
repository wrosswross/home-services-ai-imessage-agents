// Quotes for agents (Vinny via /api/internal/comms/quotes, and the Claude
// connector): create, correct in place, and take back. Before this, comms
// wrote public.quotes with its own SQL, so a correction made a second quote,
// a sent quote could never be withdrawn, and the plan's quote limit was
// skipped. Same shape as invoices.ts (spec B, applied to quotes).

import { z } from "zod";

import { cleanCustomerName, ensureCustomerForTenant } from "@/records/lib/internal-comms/customers";
import {
  contractError,
  contractResult,
  DRAFTED_VIA_VINNY,
  firstIssue,
  type InternalTenant,
} from "@/records/lib/internal-comms/route";
import { prisma } from "@/records/lib/prisma";
import {
  createQuoteForUser,
  OPEN_QUOTE_STATUSES,
  updateQuoteDraftForUser,
  withdrawQuoteForProvider,
} from "@/records/lib/quotes/write";
import type { RouteResult } from "@/records/lib/server/route-result";
import { builderLineItemTypeEnum } from "@/records/lib/validations/line-item-price";

/** A draft for the same customer this recent is a correction, not a new quote. */
export const QUOTE_CORRECTION_WINDOW_MS = 24 * 60 * 60 * 1000;

const lineItem = z.object({
  type: builderLineItemTypeEnum.optional(),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(500).nullable().optional(),
  unitPriceCents: z.number().int(),
  quantity: z.number().positive().max(100000).optional(),
  unitLabel: z.string().max(30).nullable().optional(),
});
const lineItems = z.array(lineItem).min(1, "At least one line item is required");

const QUOTE_VALID_DAYS = 30;

export const upsertQuoteBodySchema = z.object({
  customerId: z.string().uuid().optional(),
  customerName: z.string().trim().min(1).max(200),
  customerEmail: z.string().trim().email().max(255).optional(),
  customerPhone: z.string().trim().max(20).optional(),
  customerAddress: z.string().trim().max(500).optional(),
  lineItems,
  notes: z.string().max(2000).nullable().optional(),
  /** The owner wants a separate quote, not a fix to the one just made. */
  forceNew: z.boolean().optional(),
});

export const patchQuoteBodySchema = z
  .object({
    lineItems: lineItems.optional(),
    notes: z.string().max(2000).nullable().optional(),
    customerName: z.string().trim().min(1).max(200).optional(),
    customerEmail: z.string().trim().email().max(255).nullable().optional(),
    customerPhone: z.string().trim().max(20).nullable().optional(),
    customerAddress: z.string().trim().max(500).nullable().optional(),
  })
  .refine((d) => Object.values(d).some((v) => v !== undefined), { message: "Nothing to change" });

export const withdrawQuoteBodySchema = z.object({
  reason: z.string().trim().min(1).max(300),
});

/** Village's line item shape: a type on every row (custom when the agent didn't say). */
function dbLineItems(items: z.infer<typeof lineItems>) {
  return items.map((li) => ({
    type: li.type ?? "custom",
    name: li.name,
    ...(li.description ? { description: li.description } : {}),
    unitPriceCents: li.unitPriceCents,
    quantity: li.quantity ?? 1,
    ...(li.unitLabel ? { unitLabel: li.unitLabel } : {}),
  }));
}

export async function loadQuoteSummary(providerProfileId: string, quoteId: string) {
  const quote = await prisma.quote.findFirst({
    where: { id: quoteId, providerProfileId },
    select: {
      id: true,
      token: true,
      status: true,
      totalCents: true,
      customerId: true,
      customerName: true,
      notes: true,
      sentAt: true,
      createdAt: true,
      lineItems: {
        orderBy: { sortOrder: "asc" },
        select: { name: true, unitPriceCents: true, quantity: true, lineTotalCents: true },
      },
    },
  });
  if (!quote) return null;
  return {
    id: quote.id,
    token: quote.token,
    status: quote.status,
    totalCents: quote.totalCents,
    customerId: quote.customerId,
    customerName: quote.customerName,
    notes: quote.notes,
    sentAt: quote.sentAt?.toISOString() ?? null,
    createdAt: quote.createdAt.toISOString(),
    publicPath: `/quotes/${quote.token}`,
    lineItems: quote.lineItems.map((li) => ({ ...li, quantity: Number(li.quantity) })),
  };
}

type QuoteSummary = NonNullable<Awaited<ReturnType<typeof loadQuoteSummary>>>;

function routeFailure(result: RouteResult, fallback: string): RouteResult {
  const error = typeof result.body.error === "string" ? result.body.error : fallback;
  if (result.status === 403) return contractError("plan_limit", error, 403);
  if (result.status === 404) return contractError("not_found", error, 404);
  if (result.status >= 500) return contractError("failed", error, 502);
  return contractError("invalid", error, 400);
}

/**
 * POST /api/internal/comms/quotes/upsert: make a quote, or fix the draft just
 * made for this customer (within a day) instead of making a second one.
 */
export async function upsertQuoteForTenant(
  tenant: InternalTenant,
  raw: unknown,
  opts: { draftedVia?: string } = {},
): Promise<RouteResult> {
  const parsed = upsertQuoteBodySchema.safeParse(raw);
  if (!parsed.success) return contractError("invalid", firstIssue(parsed.error.issues), 400);
  const data = parsed.data;

  const customer = await ensureCustomerForTenant({
    providerProfileId: tenant.providerProfileId,
    customerId: data.customerId,
    name: data.customerName,
    phone: data.customerPhone,
    email: data.customerEmail,
    addressLine1: data.customerAddress,
    ...(opts.draftedVia ? { draftedVia: opts.draftedVia } : {}),
  });
  if (!customer.ok) return contractError("not_found", "Customer not found", 404);

  const fields = {
    customerName: customer.name,
    customerId: customer.customerId,
    ...(data.customerEmail ? { customerEmail: data.customerEmail } : {}),
    ...(data.customerPhone ? { customerPhone: data.customerPhone } : {}),
    ...(data.customerAddress ? { customerAddress: data.customerAddress } : {}),
    lineItems: dbLineItems(data.lineItems),
    ...(data.notes !== undefined ? { notes: data.notes } : {}),
  };

  if (!data.forceNew) {
    const recent = await prisma.quote.findMany({
      where: {
        providerProfileId: tenant.providerProfileId,
        customerId: customer.customerId,
        status: "draft",
        createdAt: { gt: new Date(Date.now() - QUOTE_CORRECTION_WINDOW_MS) },
        // Only a draft an agent made (Vinny or a connector). A draft the owner
        // built in the app, or one tied to a booking or an in-person
        // presentation, is never rewritten by a later draft_quote.
        draftedVia: { not: null },
        bookings: { none: {} },
        presentationSession: { is: null },
      },
      orderBy: { createdAt: "desc" },
      select: { id: true },
      take: 3,
    });
    if (recent.length > 1) {
      const candidates = (
        await Promise.all(recent.map((row) => loadQuoteSummary(tenant.providerProfileId, row.id)))
      ).filter((row): row is QuoteSummary => row !== null);
      return contractError(
        "needs_choice",
        "This customer has more than one draft quote. Edit one, or send forceNew for a separate quote",
        409,
        { candidates },
      );
    }
    if (recent.length === 1) {
      const { customerId: _keep, ...edit } = fields;
      const updated = await updateQuoteDraftForUser(tenant.userId, recent[0]!.id, edit);
      if (updated.status >= 300) return routeFailure(updated, "Could not update the quote");
      const quote = await loadQuoteSummary(tenant.providerProfileId, recent[0]!.id);
      if (!quote) return contractError("failed", "The quote was not saved", 502);
      return contractResult({ action: "updated", quote, customerNotified: null });
    }
  }

  // A new quote stays good for 30 days, like the quotes Vinny made before
  // this route existed. Owners change it in the app.
  const validUntil = new Date(Date.now() + QUOTE_VALID_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const created = await createQuoteForUser(tenant.userId, { ...fields, validUntil }, {
    draftedVia: opts.draftedVia ?? DRAFTED_VIA_VINNY,
  });
  const createdId = typeof created.body.id === "string" ? created.body.id : null;
  if (!createdId) return routeFailure(created, "Could not create the quote");
  const quote = await loadQuoteSummary(tenant.providerProfileId, createdId);
  if (!quote) return contractError("failed", "The quote was not saved", 502);
  // Past the Free cap the draft is still saved; it counts when it is sent.
  const warnings = created.status === 403 ? ["document_cap_reached"] : [];
  return contractResult({ action: "created", quote, warnings, customerNotified: null }, 201);
}

/** PATCH /api/internal/comms/quotes/:id: fix an open quote in place (same link, nothing re-sent). */
export async function patchQuoteForTenant(
  tenant: InternalTenant,
  quoteId: string,
  raw: unknown,
): Promise<RouteResult> {
  const parsed = patchQuoteBodySchema.safeParse(raw);
  if (!parsed.success) return contractError("invalid", firstIssue(parsed.error.issues), 400);
  const before = await loadQuoteSummary(tenant.providerProfileId, quoteId);
  if (!before) return contractError("not_found", "Quote not found", 404);
  if (!(OPEN_QUOTE_STATUSES as readonly string[]).includes(before.status)) {
    return contractError("unsupported", `This quote is ${before.status}, so it can't be changed`, 409);
  }
  const data = parsed.data;
  const body = {
    ...(data.lineItems ? { lineItems: dbLineItems(data.lineItems) } : {}),
    ...(data.notes !== undefined ? { notes: data.notes } : {}),
    ...(data.customerName ? { customerName: cleanCustomerName(data.customerName) || data.customerName } : {}),
    ...(data.customerEmail !== undefined ? { customerEmail: data.customerEmail } : {}),
    ...(data.customerPhone !== undefined ? { customerPhone: data.customerPhone } : {}),
    ...(data.customerAddress !== undefined ? { customerAddress: data.customerAddress } : {}),
  };
  const result = await updateQuoteDraftForUser(tenant.userId, quoteId, body, { allowSent: true });
  if (result.status >= 300) return routeFailure(result, "Could not update the quote");
  const quote = await loadQuoteSummary(tenant.providerProfileId, quoteId);
  if (!quote) return contractError("failed", "The quote was not saved", 502);
  return contractResult({ changed: Object.keys(body), before, quote, customerNotified: null });
}

/** POST /api/internal/comms/quotes/:id/withdraw: take a quote back. Never messages the customer. */
export async function withdrawQuoteForTenant(
  tenant: InternalTenant,
  quoteId: string,
  raw: unknown,
  opts: { draftedVia?: string } = {},
): Promise<RouteResult> {
  const parsed = withdrawQuoteBodySchema.safeParse(raw);
  if (!parsed.success) return contractError("invalid", firstIssue(parsed.error.issues), 400);
  const result = await withdrawQuoteForProvider({
    providerProfileId: tenant.providerProfileId,
    actorUserId: tenant.userId,
    quoteId,
    reason: parsed.data.reason,
    via: opts.draftedVia ?? DRAFTED_VIA_VINNY,
  });
  if (!result.ok) {
    return result.status === 404
      ? contractError("not_found", result.error, 404)
      : contractError("unsupported", result.error, 409);
  }
  const quote = await loadQuoteSummary(tenant.providerProfileId, quoteId);
  return contractResult({ withdrawn: result.withdrawn, reason: parsed.data.reason, quote, customerNotified: null });
}
