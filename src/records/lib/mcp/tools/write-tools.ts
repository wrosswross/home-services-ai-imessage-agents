import { z } from "zod";
import type { Prisma } from "@/records/db/client";
import { prisma } from "@/records/lib/prisma";
import { tryNormalizePhoneStrict } from "@/records/lib/auth/phone";
import { isUsableBookingCoord, resolveBookingAddress } from "@/records/lib/address/resolve-booking-coords";
import { providerInstantToWallClock } from "@/records/lib/calendar/wall-clock";
import { createCustomerForUser, updateCustomerForUser } from "@/records/lib/customers/write";
import { resolveCardDashboardHref } from "@/records/lib/inbox/card-dashboard-link";
import { loadBookingInvoicePrefill } from "@/records/lib/invoices/load-booking-invoice-prefill";
import { upsertInvoiceForTenant } from "@/records/lib/internal-comms/invoices";
import { createJobForTenant } from "@/records/lib/internal-comms/jobs";
import { createInvoiceForUser, updateInvoiceDraftForUser } from "@/records/lib/invoices/write";
import {
  contractToMcp,
  editInvoice,
  invoiceEditFields,
  tenantOf,
} from "@/records/lib/mcp/tools/record-tools";
import { createQuoteForUser, updateQuoteDraftForUser } from "@/records/lib/quotes/write";
import type { McpContext } from "@/records/lib/mcp/auth";
import { mcpError, mcpSuccess } from "@/records/lib/mcp/respond";
import {
  absoluteUrl,
  draftedViaLabel,
  requireWriteScope,
  routeError,
  PLANS_PATH,
  withIdempotency,
} from "@/records/lib/mcp/write-support";

const NOTES_MAX = 1000;

const requestId = z
  .string()
  .min(8)
  .max(100)
  .optional()
  .describe(
    "Optional unique id for this request. Retrying with the same requestId returns the first result instead of creating a duplicate.",
  );

const contactFields = {
  email: z.string().email().max(255).optional().describe("Customer email."),
  phone: z.string().max(20).optional().describe("Customer mobile number."),
  addressLine1: z.string().max(200).optional().describe("Street address."),
  city: z.string().max(100).optional(),
  state: z.string().max(50).optional(),
  zip: z.string().max(10).optional(),
};

const lineItem = z.object({
  type: z
    .enum(["service", "package", "addon", "custom", "credit"])
    .describe(
      "service/package/addon when the line comes from list_services (pass its id as referenceId); custom for anything else; credit for a discount (negative price).",
    ),
  referenceId: z
    .string()
    .uuid()
    .optional()
    .describe("Service, package or add-on id from list_services."),
  name: z.string().min(1).max(200),
  description: z.string().max(500).optional(),
  unitPriceCents: z
    .number()
    .int()
    .describe("Price per unit in cents. Negative only for credit lines."),
  quantity: z.number().positive().max(100000),
  unitLabel: z.string().max(30).optional().describe('Unit name, e.g. "hour" or "sq ft".'),
});

function dashboardUrl(kind: "quote" | "invoice" | "booking", id: string): string | null {
  const href = resolveCardDashboardHref(kind, id);
  return href ? absoluteUrl(href) : null;
}

async function ownedCustomer(ctx: McpContext, customerId: string) {
  return prisma.customer.findFirst({
    where: { id: customerId, providerProfileId: ctx.providerProfileId },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      addressLine1: true,
      city: true,
      state: true,
      zip: true,
      latitude: true,
      longitude: true,
      notes: true,
    },
  });
}

type TypedAddress = {
  addressLine1?: string;
  city?: string;
  state?: string;
  zip?: string;
};

type SavedAddress = {
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  latitude: Prisma.Decimal | number | null;
  longitude: Prisma.Decimal | number | null;
};

type JobAddress = {
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  latitude: number | null;
  longitude: number | null;
};

function leadingNumber(value: string | null | undefined): string | null {
  return value?.trim().match(/^(\d+)/)?.[1] ?? null;
}

const STREET_NOISE = new Set([
  "n",
  "s",
  "e",
  "w",
  "ne",
  "nw",
  "se",
  "sw",
  "north",
  "south",
  "east",
  "west",
  "st",
  "street",
  "ave",
  "avenue",
  "rd",
  "road",
  "ln",
  "lane",
  "dr",
  "drive",
  "blvd",
  "ct",
  "court",
  "pl",
  "place",
  "way",
  "the",
]);

/** Distinctive words of the street name, e.g. "123 N Maple St, Austin" -> ["maple"]. */
function streetWords(line1: string | null | undefined): string[] {
  const street = (line1 ?? "").split(",")[0] ?? "";
  return street
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !/^\d/.test(w) && !STREET_NOISE.has(w));
}

function sameCode(typed: string | null | undefined, found: string, pattern: RegExp): boolean {
  const a = typed?.trim().toUpperCase() ?? "";
  const b = found.trim().toUpperCase();
  if (!pattern.test(a) || !pattern.test(b)) return true;
  return a === b;
}

/**
 * The Places lookup returns its best guess even for an address that doesn't
 * exist. Only accept the match when the parts the provider typed agree with
 * it: same house number and street name, and same state and ZIP where both
 * are codes.
 */
function sameAddress(
  typed: { addressLine1: string | null; state: string | null; zip: string | null },
  found: { line1: string; state: string; zip: string },
): boolean {
  const typedNumber = leadingNumber(typed.addressLine1);
  if (typedNumber && leadingNumber(found.line1) !== typedNumber) return false;
  const typedWords = streetWords(typed.addressLine1);
  const foundLine = found.line1.toLowerCase();
  if (typedWords.length > 0 && !typedWords.some((w) => foundLine.includes(w))) return false;
  if (!sameCode(typed.state, found.state, /^[A-Z]{2}$/)) return false;
  if (!sameCode(typed.zip, found.zip, /^\d{5}$/)) return false;
  return true;
}

/** resolveBookingAddress pads missing parts for NOT NULL booking columns. */
function unpadded(value: string, fallback: string | null): string | null {
  return value && value !== "\u2014" && value !== "00000" ? value : fallback;
}

/**
 * A quote can only be sent once its job address has map coordinates. In the
 * app those come from the address picker; here they come from the saved
 * address when nothing new was typed, or from the same Places lookup bookings
 * use. A typed address that can't be matched is kept, without coordinates.
 */
async function quoteJobAddress(
  typed: TypedAddress,
  saved: SavedAddress | null,
): Promise<JobAddress & { verified: boolean }> {
  const typedAny = [typed.addressLine1, typed.city, typed.state, typed.zip].some((v) => v?.trim());
  const merged = {
    addressLine1: typed.addressLine1 ?? saved?.addressLine1 ?? null,
    city: typed.city ?? saved?.city ?? null,
    state: typed.state ?? saved?.state ?? null,
    zip: typed.zip ?? saved?.zip ?? null,
  };
  const none = { ...merged, latitude: null, longitude: null, verified: false };
  if (!merged.addressLine1?.trim()) return none;

  const savedLat = saved?.latitude == null ? null : Number(saved.latitude);
  const savedLng = saved?.longitude == null ? null : Number(saved.longitude);
  if (!typedAny && isUsableBookingCoord(savedLat, savedLng) && savedLng !== null) {
    return { ...merged, latitude: savedLat, longitude: savedLng, verified: true };
  }

  const resolved = await resolveBookingAddress({
    line1: merged.addressLine1,
    city: merged.city,
    state: merged.state,
    zip: merged.zip,
  });
  if (resolved.latitude == null || resolved.longitude == null) return none;
  if (!sameAddress(merged, resolved)) return none;
  return {
    addressLine1: unpadded(resolved.line1, merged.addressLine1),
    city: unpadded(resolved.city, merged.city),
    state: unpadded(resolved.state, merged.state),
    zip: unpadded(resolved.zip, merged.zip),
    latitude: resolved.latitude,
    longitude: resolved.longitude,
    verified: true,
  };
}

const UNVERIFIED_ADDRESS_NOTE =
  "Village couldn't match this job address on the map, so the quote can't be sent yet. Correct it with update_draft, or open the quote in Village and choose the address from the suggestions.";

/* ------------------------------------------------------------------ customers */

export const createCustomerInputSchema = {
  name: z.string().min(1).max(200).describe("Customer's full name."),
  ...contactFields,
  notes: z.string().max(NOTES_MAX).optional().describe("Private notes for the provider."),
  requestId,
};

export async function createCustomer(
  ctx: McpContext,
  args: {
    name: string;
    email?: string;
    phone?: string;
    addressLine1?: string;
    city?: string;
    state?: string;
    zip?: string;
    notes?: string;
    requestId?: string;
  },
) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;

  return withIdempotency(ctx, "create_customer", args.requestId, async () => {
    // Same matching as the rest of Village: phone (last 10 digits) or email.
    const phone = args.phone?.trim()
      ? (tryNormalizePhoneStrict(args.phone) ?? args.phone.trim())
      : null;
    const email = args.email?.trim().toLowerCase() || null;
    const match: Prisma.CustomerWhereInput[] = [];
    if (phone) {
      const digits = phone.replace(/\D/g, "");
      match.push({ phone });
      if (digits.length >= 10) match.push({ phone: { endsWith: digits.slice(-10) } });
    }
    if (email) match.push({ email: { equals: email, mode: "insensitive" } });
    if (match.length > 0) {
      const existing = await prisma.customer.findFirst({
        where: { providerProfileId: ctx.providerProfileId, OR: match },
        select: { id: true, name: true },
      });
      if (existing) {
        ctx.audit = { entityType: "customer", entityId: existing.id };
        return mcpSuccess({
          summary: `${existing.name} is already a customer, so nothing new was created. Use update_customer to change their details.`,
          customerId: existing.id,
          alreadyExisted: true,
        });
      }
    }

    const result = await createCustomerForUser(
      ctx.userId,
      {
        name: args.name,
        email: email ?? undefined,
        phone: phone ?? undefined,
        addressLine1: args.addressLine1,
        city: args.city,
        state: args.state,
        zip: args.zip,
        notes: args.notes,
      },
      { draftedVia: draftedViaLabel(ctx) },
    );
    const failed = routeError(result);
    if (failed) return failed;
    const customerId = String(result.body.id);
    ctx.audit = { entityType: "customer", entityId: customerId };
    return mcpSuccess({
      summary: `Added ${args.name} as a customer.`,
      customerId,
      alreadyExisted: false,
    });
  });
}

export const updateCustomerInputSchema = {
  customerId: z.string().uuid().describe("Customer id from list_customers or create_customer."),
  name: z.string().min(1).max(200).optional(),
  ...contactFields,
};

export async function updateCustomer(
  ctx: McpContext,
  args: {
    customerId: string;
    name?: string;
    email?: string;
    phone?: string;
    addressLine1?: string;
    city?: string;
    state?: string;
    zip?: string;
  },
) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;
  const { customerId, ...changes } = args;
  if (Object.values(changes).every((v) => v === undefined)) {
    return mcpError("Nothing to change. Pass at least one field to update.");
  }
  const result = await updateCustomerForUser(ctx.userId, customerId, changes);
  const failed = routeError(result);
  if (failed) return failed;
  ctx.audit = { entityType: "customer", entityId: customerId };
  return mcpSuccess({
    summary: `Updated ${String(result.body.name ?? "the customer")}.`,
    customerId,
    updatedFields: Object.keys(changes).filter(
      (k) => changes[k as keyof typeof changes] !== undefined,
    ),
  });
}

export const addCustomerNoteInputSchema = {
  customerId: z.string().uuid().describe("Customer id."),
  note: z.string().min(1).max(300).describe("The note to add. Private to the provider."),
};

export async function addCustomerNote(ctx: McpContext, args: { customerId: string; note: string }) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;
  const customer = await ownedCustomer(ctx, args.customerId);
  if (!customer) return mcpError("Customer not found.", { customerId: args.customerId });

  const today = providerInstantToWallClock(new Date(), ctx.timezone).toISOString().slice(0, 10);
  const line = `${today}: ${args.note.trim()}`;
  const notes = customer.notes?.trim() ? `${customer.notes.trim()}\n${line}` : line;
  if (notes.length > NOTES_MAX) {
    return mcpError(
      `This customer's notes are nearly full (${customer.notes?.length ?? 0} of ${NOTES_MAX} characters). Shorten the note, or tidy the existing notes in Village first.`,
    );
  }
  const result = await updateCustomerForUser(ctx.userId, customer.id, { notes });
  const failed = routeError(result);
  if (failed) return failed;
  ctx.audit = { entityType: "customer", entityId: customer.id };
  return mcpSuccess({
    summary: `Added a note to ${customer.name}.`,
    customerId: customer.id,
    note: line,
  });
}

/* --------------------------------------------------------------------- quotes */

const documentCustomerFields = {
  customerId: z
    .string()
    .uuid()
    .optional()
    .describe(
      "Existing customer id. Name and contact details are filled from the customer when omitted.",
    ),
  customerName: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("Required when customerId is not given."),
  customerEmail: z.string().email().optional(),
  customerPhone: z.string().max(20).optional(),
};

async function documentCustomer(
  ctx: McpContext,
  args: {
    customerId?: string;
    customerName?: string;
    customerEmail?: string;
    customerPhone?: string;
  },
) {
  if (!args.customerId) {
    if (!args.customerName) return { error: mcpError("Pass customerId or customerName.") };
    return {
      fields: {
        customerName: args.customerName,
        customerEmail: args.customerEmail ?? null,
        customerPhone: args.customerPhone ?? null,
      },
      customer: null,
    };
  }
  const customer = await ownedCustomer(ctx, args.customerId);
  if (!customer) return { error: mcpError("Customer not found.", { customerId: args.customerId }) };
  return {
    fields: {
      customerId: customer.id,
      customerName: args.customerName ?? customer.name,
      customerEmail: args.customerEmail ?? customer.email,
      customerPhone: args.customerPhone ?? customer.phone,
    },
    customer,
  };
}

function overCapNote(kind: "quote" | "invoice", body: Record<string, unknown>) {
  const upgrade = (body.upgrade ?? {}) as { used?: number; included?: number; resetsOn?: string };
  return {
    overPlanLimit: true,
    note: `Saved as a draft, but this month's ${kind} limit is used (${upgrade.used ?? "?"} of ${upgrade.included ?? "?"}). It can't be sent until the plan changes or the limit resets${upgrade.resetsOn ? ` on ${upgrade.resetsOn.slice(0, 10)}` : ""}.`,
    plansUrl: absoluteUrl(PLANS_PATH),
  };
}

export const draftQuoteInputSchema = {
  ...documentCustomerFields,
  addressLine1: z.string().max(200).optional().describe("Job site street address."),
  city: z.string().max(100).optional(),
  state: z.string().max(50).optional(),
  zip: z.string().max(10).optional(),
  notes: z.string().max(2000).optional().describe("Notes shown on the quote."),
  validUntil: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Last day the quote is valid, YYYY-MM-DD."),
  lineItems: z.array(lineItem).min(1).max(50),
  requestId,
};

export async function draftQuote(
  ctx: McpContext,
  args: z.infer<z.ZodObject<typeof draftQuoteInputSchema>>,
) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;

  return withIdempotency(ctx, "draft_quote", args.requestId, async () => {
    const who = await documentCustomer(ctx, args);
    if ("error" in who && who.error) return who.error;
    const { verified: addressVerified, ...address } = await quoteJobAddress(args, who.customer);
    const result = await createQuoteForUser(
      ctx.userId,
      {
        ...who.fields,
        ...address,
        notes: args.notes ?? null,
        validUntil: args.validUntil ?? null,
        lineItems: args.lineItems,
      },
      { draftedVia: draftedViaLabel(ctx) },
    );
    const quoteId = typeof result.body.id === "string" ? result.body.id : null;
    const capped = result.status === 403 && quoteId !== null && result.body.upgrade;
    if (!capped) {
      const failed = routeError(result);
      if (failed) return failed;
    }
    if (!quoteId) return mcpError("Village could not save that quote.");
    ctx.audit = { entityType: "quote", entityId: quoteId };
    const totalCents = args.lineItems.reduce(
      (sum, li) => sum + Math.round(li.unitPriceCents * li.quantity),
      0,
    );
    return mcpSuccess({
      summary: `Drafted a quote for ${who.fields.customerName} totaling ${totalCents} cents. It has not been sent.`,
      quoteId,
      status: "draft",
      totalCents,
      dashboardUrl: dashboardUrl("quote", quoteId),
      addressVerified,
      ...(address.addressLine1 && !addressVerified ? { addressNote: UNVERIFIED_ADDRESS_NOTE } : {}),
      ...(capped ? overCapNote("quote", result.body) : {}),
    });
  });
}

/* ------------------------------------------------------------------- invoices */

export const draftInvoiceInputSchema = {
  quoteId: z.string().uuid().optional().describe("Copy customer and line items from this quote."),
  jobId: z
    .string()
    .uuid()
    .optional()
    .describe(
      "Bill this job. Line items come from the job's quote or service when lineItems is omitted.",
    ),
  ...documentCustomerFields,
  notes: z.string().max(2000).optional().describe("Notes shown on the invoice."),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Due date, YYYY-MM-DD."),
  lineItems: z.array(lineItem).min(1).max(50).optional(),
  forceNew: z
    .boolean()
    .optional()
    .describe(
      "true only when the owner wants a separate, additional invoice. Otherwise an open invoice for the same job is edited instead of duplicated.",
    ),
  requestId,
};

/**
 * Drop null, undefined and empty-string fields: the shared schema takes
 * "absent", not null, and older customer rows store "" for a missing email.
 */
function definedFields(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(body).filter(
      ([, v]) => v !== null && v !== undefined && !(typeof v === "string" && v.trim() === ""),
    ),
  );
}

export async function draftInvoice(
  ctx: McpContext,
  args: z.infer<z.ZodObject<typeof draftInvoiceInputSchema>>,
) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;

  return withIdempotency(ctx, "draft_invoice", args.requestId, async () => {
    // No new amounts and the job already has an open invoice: hand that one
    // back. Rebuilding it from the job would undo the owner's own edits on an
    // invoice they may already have sent.
    if (args.jobId && !args.lineItems && !args.forceNew) {
      const open = await prisma.invoice.findFirst({
        where: {
          providerProfileId: ctx.providerProfileId,
          bookingId: args.jobId,
          status: { in: ["draft", "sent", "viewed", "overdue"] },
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, invoiceNumber: true, status: true, totalCents: true },
      });
      if (open) {
        ctx.audit = { entityType: "invoice", entityId: open.id };
        return mcpSuccess({
          summary: `This job already has invoice ${open.invoiceNumber} (${open.status}). Nothing was changed. To change it use update_draft with its id; to bill something separate pass forceNew.`,
          invoiceId: open.id,
          invoiceNumber: open.invoiceNumber,
          status: open.status,
          totalCents: open.totalCents,
          action: "existing",
          dashboardUrl: dashboardUrl("invoice", open.id),
        });
      }
    }

    // Copying a quote with no new line items: the quote-to-invoice path,
    // linked to the job when one was named.
    if (args.quoteId && !args.lineItems) {
      const body: Record<string, unknown> = {
        quoteId: args.quoteId,
        bookingId: args.jobId ?? null,
      };
      if (args.notes !== undefined) body.notes = args.notes;
      if (args.dueDate !== undefined) body.dueAt = args.dueDate;
      const result = await createInvoiceForUser(ctx.userId, body, {
        draftedVia: draftedViaLabel(ctx),
      });
      const invoiceId = typeof result.body.id === "string" ? result.body.id : null;
      const capped = result.status === 403 && invoiceId !== null && result.body.upgrade;
      if (!capped) {
        const failed = routeError(result);
        if (failed) return failed;
      }
      if (!invoiceId) return mcpError("Village could not save that invoice.");
      ctx.audit = { entityType: "invoice", entityId: invoiceId };
      return mcpSuccess({
        summary: `Drafted ${typeof result.body.invoiceNumber === "string" ? `invoice ${result.body.invoiceNumber}` : "an invoice"}. It has not been sent.`,
        invoiceId,
        invoiceNumber: result.body.invoiceNumber ?? null,
        status: "draft",
        totalCents: typeof result.body.totalCents === "number" ? result.body.totalCents : null,
        dashboardUrl: dashboardUrl("invoice", invoiceId),
        ...(capped ? overCapNote("invoice", result.body) : {}),
      });
    }

    // Everything else goes through the same upsert Vinny uses: an open
    // invoice for this job (or a close match) is edited, never duplicated.
    let body: Record<string, unknown>;
    if (args.jobId && !args.lineItems) {
      const prefill = await loadBookingInvoicePrefill(ctx.providerProfileId, args.jobId);
      if (!prefill) return mcpError("Job not found.", { jobId: args.jobId });
      body = { ...prefill, bookingId: args.jobId };
    } else {
      if (!args.lineItems) return mcpError("Pass quoteId, jobId, or lineItems.");
      const who = await documentCustomer(ctx, args);
      if ("error" in who && who.error) return who.error;
      body = {
        ...who.fields,
        quoteId: args.quoteId,
        bookingId: args.jobId,
        lineItems: args.lineItems,
      };
    }
    if (args.notes !== undefined) body.notes = args.notes;
    if (args.dueDate !== undefined) body.dueAt = args.dueDate;
    if (args.forceNew) body.forceNew = true;

    const result = await upsertInvoiceForTenant(await tenantOf(ctx), definedFields(body), {
      draftedVia: draftedViaLabel(ctx),
    });
    return contractToMcp(result, (res) => {
      const invoice = (res.invoice ?? {}) as {
        id?: string;
        invoiceNumber?: string;
        status?: string;
        totalCents?: number;
      };
      if (!invoice.id) return mcpError("Village could not save that invoice.");
      ctx.audit = { entityType: "invoice", entityId: invoice.id };
      const warnings = Array.isArray(res.warnings) ? (res.warnings as string[]) : [];
      const updated = res.action === "updated";
      const sent = invoice.status && invoice.status !== "draft";
      return mcpSuccess({
        summary: updated
          ? `Updated the open invoice ${invoice.invoiceNumber ?? ""} for this job instead of making a second one.${sent ? " Same number and link; nothing was re-sent." : " It has not been sent."}`.replace(
              "  ",
              " ",
            )
          : `Drafted invoice ${invoice.invoiceNumber ?? ""}. It has not been sent.`.replace(
              "  ",
              " ",
            ),
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber ?? null,
        status: invoice.status ?? "draft",
        totalCents: invoice.totalCents ?? null,
        action: res.action,
        dashboardUrl: dashboardUrl("invoice", invoice.id),
        ...(warnings.includes("document_cap_reached")
          ? {
              overPlanLimit: true,
              note: "Saved as a draft, but this month's invoice limit is used. It can't be sent until the plan changes or the limit resets.",
              plansUrl: absoluteUrl(PLANS_PATH),
            }
          : {}),
      });
    });
  });
}

/* ---------------------------------------------------------------- update draft */

export const updateDraftInputSchema = {
  kind: z.enum(["quote", "invoice"]),
  id: z
    .string()
    .uuid()
    .describe(
      "Quote or invoice id. Quotes: drafts only. Invoices: any open one, sent included, until it's paid or voided.",
    ),
  customerId: z.string().uuid().optional().describe("Link a different customer."),
  notes: z.string().max(2000).optional(),
  validUntil: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Quotes only. Last valid day, YYYY-MM-DD."),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Invoices only. Due date, YYYY-MM-DD."),
  lineItems: z
    .array(lineItem)
    .min(1)
    .max(50)
    .optional()
    .describe("Replaces all line items when given."),
  addressLine1: z
    .string()
    .max(200)
    .optional()
    .describe("Quotes only. Job site street address; Village matches it on the map."),
  city: z.string().max(100).optional().describe("Quotes only."),
  state: z.string().max(50).optional().describe("Quotes only."),
  zip: z.string().max(10).optional().describe("Quotes only."),
  ...invoiceEditFields,
};

export async function updateDraft(
  ctx: McpContext,
  args: z.infer<z.ZodObject<typeof updateDraftInputSchema>>,
) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;

  const body: Record<string, unknown> = {};
  if (args.customerId !== undefined) body.customerId = args.customerId;
  if (args.notes !== undefined) body.notes = args.notes;
  if (args.lineItems !== undefined) body.lineItems = args.lineItems;
  if (args.kind === "quote" && args.validUntil !== undefined) body.validUntil = args.validUntil;
  if (args.kind === "invoice" && args.dueDate !== undefined) body.dueAt = args.dueDate;

  const typedAddress = [args.addressLine1, args.city, args.state, args.zip].some(
    (v) => v !== undefined,
  );
  let addressVerified: boolean | undefined;
  if (typedAddress) {
    if (args.kind !== "quote") return mcpError("A job address can only be set on a quote.");
    const quote = await prisma.quote.findFirst({
      where: { id: args.id, providerProfileId: ctx.providerProfileId },
      select: {
        addressLine1: true,
        city: true,
        state: true,
        zip: true,
        latitude: true,
        longitude: true,
      },
    });
    if (!quote) return mcpError("Quote not found.");
    const { verified, ...address } = await quoteJobAddress(args, quote);
    Object.assign(body, address);
    addressVerified = verified;
  }

  if (args.kind === "invoice" && args.tipCents !== undefined) body.tipCents = args.tipCents;

  if (Object.keys(body).length === 0) {
    return mcpError("Nothing to change. Pass at least one field to update.");
  }

  // Invoices edit in place whatever their send state, like Vinny's.
  if (args.kind === "invoice") {
    if (body.customerId !== undefined) {
      // A draft nobody has seen can still move to another customer.
      const current = await prisma.invoice.findFirst({
        where: { id: args.id, providerProfileId: ctx.providerProfileId },
        select: { status: true },
      });
      if (!current) return mcpError("Invoice not found.");
      if (current.status !== "draft") {
        return mcpError(
          "This invoice was already sent, so it can't move to another customer. Void it and draft a new one.",
        );
      }
      const result = await updateInvoiceDraftForUser(ctx.userId, args.id, body);
      const failed = routeError(result);
      if (failed) return failed;
      ctx.audit = { entityType: "invoice", entityId: args.id };
      return mcpSuccess({
        summary: "Updated the draft invoice. It has not been sent.",
        id: args.id,
        kind: "invoice",
        updatedFields: Object.keys(body),
        dashboardUrl: dashboardUrl("invoice", args.id),
      });
    }
    return editInvoice(ctx, args.id, body);
  }

  // Open quotes (sent included) are fixed in place: same link, nothing re-sent.
  const result = await updateQuoteDraftForUser(ctx.userId, args.id, body, { allowSent: true });
  const failed = routeError(result);
  if (failed) return failed;
  ctx.audit = { entityType: args.kind, entityId: args.id };
  const saved = await prisma.quote.findFirst({ where: { id: args.id }, select: { status: true } });
  const isDraft = !saved || saved.status === "draft";
  return mcpSuccess({
    summary: isDraft
      ? "Updated the draft quote. It has not been sent."
      : "Updated the quote. The customer's existing link now shows the change; nothing new was sent. Offer prepare_send if they should be told.",
    status: saved?.status ?? "draft",
    id: args.id,
    kind: args.kind,
    updatedFields: Object.keys(body),
    dashboardUrl: dashboardUrl(args.kind, args.id),
    ...(addressVerified === undefined ? {} : { addressVerified }),
    ...(addressVerified === false ? { addressNote: UNVERIFIED_ADDRESS_NOTE } : {}),
  });
}

/* ------------------------------------------------------------------------ jobs */

export const createJobInputSchema = {
  customerId: z.string().uuid().optional().describe("Existing customer id."),
  customerName: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe("Required when customerId is not given."),
  customerPhone: z.string().max(20).optional(),
  customerEmail: z.string().email().max(255).optional(),
  serviceId: z.string().uuid().optional().describe("Service id from list_services."),
  customServiceName: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe("Use when the job isn't on the service menu."),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .describe("Job date, YYYY-MM-DD, in the provider's timezone."),
  startTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .describe("Start time, 24-hour HH:MM, in the provider's timezone."),
  durationMin: z.number().int().min(15).max(1440).optional(),
  priceCents: z.number().int().min(0).optional(),
  notes: z.string().max(1000).optional().describe("Job notes for the provider and crew."),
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
    .optional()
    .describe("Job site. Defaults to the customer's saved address."),
  confirmUnusual: z
    .boolean()
    .optional()
    .describe(
      "true only after the owner confirmed an odd time, date or length this tool asked about",
    ),
  confirmDuplicate: z
    .boolean()
    .optional()
    .describe(
      "true only after the owner said to add this next to the customer's other job near that time",
    ),
  requestId,
};

export async function createJob(
  ctx: McpContext,
  args: z.infer<z.ZodObject<typeof createJobInputSchema>>,
) {
  const denied = requireWriteScope(ctx);
  if (denied) return denied;
  if (!args.serviceId && !args.customServiceName) {
    return mcpError("Pass serviceId (from list_services) or customServiceName.");
  }

  return withIdempotency(ctx, "create_job", args.requestId, async () => {
    let customer: Awaited<ReturnType<typeof ownedCustomer>> = null;
    if (args.customerId) {
      customer = await ownedCustomer(ctx, args.customerId);
      if (!customer) return mcpError("Customer not found.", { customerId: args.customerId });
    }
    const customerName = args.customerName ?? customer?.name;
    if (!customerName) return mcpError("Pass customerId or customerName.");

    const address = args.address ?? {
      line1: customer?.addressLine1 ?? undefined,
      city: customer?.city ?? undefined,
      state: customer?.state ?? undefined,
      zip: customer?.zip && /^\d{5}$/.test(customer.zip) ? customer.zip : undefined,
    };

    // Same create Vinny uses: unusual times and likely duplicates come back as
    // a question for the owner instead of a second job.
    const result = await createJobForTenant(
      await tenantOf(ctx),
      definedFields({
        customerId: customer?.id,
        customerName,
        customerPhone: args.customerPhone ?? customer?.phone ?? undefined,
        customerEmail: args.customerEmail ?? customer?.email ?? undefined,
        providerServiceId: args.serviceId,
        customServiceName: args.serviceId ? undefined : args.customServiceName,
        // Job times are stored as the provider's wall-clock digits (see
        // src/lib/calendar/wall-clock.ts), so the local date and time go in as-is.
        scheduledAt: `${args.date}T${args.startTime}:00.000Z`,
        durationMin: args.durationMin,
        priceCents: args.priceCents,
        customerNotes: args.notes,
        address: definedFields(address as Record<string, unknown>),
        confirmUnusual: args.confirmUnusual,
        confirmDuplicate: args.confirmDuplicate,
      }),
      { draftedVia: draftedViaLabel(ctx) },
    );
    return contractToMcp(result, (body) => {
      const jobId = String(body.bookingId);
      ctx.audit = { entityType: "job", entityId: jobId };
      return mcpSuccess({
        summary: `Added a job for ${customerName} on ${args.date} at ${args.startTime}. The customer has not been notified.`,
        jobId,
        dashboardUrl: dashboardUrl("booking", jobId),
        calendarVisible: body.calendarVisible,
        customerNotified: false,
      });
    });
  });
}
