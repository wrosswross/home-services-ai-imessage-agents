// Invoice create and draft update, shared by the invoice API routes and the MCP write tools.
import { prisma } from "@/records/lib/prisma";
import { queueQuickBooksSync } from "@/records/lib/quickbooks/queue";
import {
  createInvoiceSchema,
  updateInvoiceSchema,
  computeInvoiceTotals,
  formatInvoiceNumber,
  generateInvoiceToken,
  parseInvoiceDueAt,
  toStoredLineItemType,
  type InvoiceLineItemInput,
} from "@/records/lib/validations/invoice";
import { parseProviderTipCents } from "@/records/lib/invoices/tip";
import { persistNestedLineItems } from "@/records/lib/builders/line-items";
import type { LineItemType, Prisma } from "@/records/db/client";
import { hasProviderPlanFeature } from "@/records/lib/tier/features";
import {
  CAP_REACHED_MESSAGE,
  checkDocumentCap,
  documentCapPayload,
} from "@/records/lib/billing/document-usage";
import { getProviderPlanAccess } from "@/records/lib/tier/provider-access";
import { resolveCustomerProfileId } from "@/records/lib/quotes/resolve-customer-profile";
import { resolveOrCreateCustomer } from "@/records/lib/customers/resolve-or-create";
import { composeQuoteCustomerAddress } from "@/records/lib/quotes/quote-address";
import { routeResult, type RouteResult } from "@/records/lib/server/route-result";

type TxClient = Prisma.TransactionClient;

async function seedInvoiceJobCosts(
  tx: TxClient,
  input: {
    providerProfileId: string;
    bookingId: string;
    invoiceId: string;
    lineItems: Array<{
      id: string;
      type: LineItemType;
      referenceId: string | null;
      name: string;
      quantity: number;
    }>;
    fallbackExpenseDate: Date;
  },
) {
  const serviceIds = input.lineItems
    .filter(
      (item): item is typeof item & { referenceId: string } =>
        item.type === "service" && item.referenceId != null,
    )
    .map((item) => item.referenceId);
  const addOnIds = input.lineItems
    .filter(
      (item): item is typeof item & { referenceId: string } =>
        item.type === "addon" && item.referenceId != null,
    )
    .map((item) => item.referenceId);
  const packageIds = input.lineItems
    .filter(
      (item): item is typeof item & { referenceId: string } =>
        item.type === "package" && item.referenceId != null,
    )
    .map((item) => item.referenceId);
  const subserviceIds = input.lineItems
    .filter(
      (item): item is typeof item & { referenceId: string } =>
        item.type === "subservice" && item.referenceId != null,
    )
    .map((item) => item.referenceId);

  const [services, addOns, packages, subservices, booking] = await Promise.all([
    serviceIds.length
      ? tx.providerService.findMany({
          where: {
            id: { in: serviceIds },
            providerProfileId: input.providerProfileId,
            isActive: true,
          },
          select: { id: true, defaultCostCents: true },
        })
      : Promise.resolve([]),
    addOnIds.length
      ? tx.addOn.findMany({
          where: {
            id: { in: addOnIds },
            providerProfileId: input.providerProfileId,
            isActive: true,
          },
          select: { id: true, defaultCostCents: true },
        })
      : Promise.resolve([]),
    packageIds.length
      ? tx.servicePackage.findMany({
          where: {
            id: { in: packageIds },
            providerProfileId: input.providerProfileId,
            isActive: true,
          },
          select: { id: true, defaultCostCents: true },
        })
      : Promise.resolve([]),
    subserviceIds.length
      ? tx.subservice.findMany({
          where: {
            id: { in: subserviceIds },
            providerService: {
              providerProfileId: input.providerProfileId,
            },
          },
          select: { id: true, defaultCostCents: true },
        })
      : Promise.resolve([]),
    tx.booking.findFirst({
      where: { id: input.bookingId, providerProfileId: input.providerProfileId },
      select: { scheduledAt: true },
    }),
  ]);

  const defaultCostByReference = new Map<string, number>();
  for (const service of services) {
    if (service.defaultCostCents !== null) {
      defaultCostByReference.set(service.id, service.defaultCostCents);
    }
  }
  for (const addOn of addOns) {
    if (addOn.defaultCostCents !== null) {
      defaultCostByReference.set(addOn.id, addOn.defaultCostCents);
    }
  }
  for (const pkg of packages) {
    if (pkg.defaultCostCents !== null) {
      defaultCostByReference.set(pkg.id, pkg.defaultCostCents);
    }
  }
  for (const sub of subservices) {
    if (sub.defaultCostCents !== null) {
      defaultCostByReference.set(sub.id, sub.defaultCostCents);
    }
  }

  const expenseDate = booking?.scheduledAt ?? input.fallbackExpenseDate;

  for (const item of input.lineItems) {
    if (!item.referenceId) continue;
    const defaultCostCents = defaultCostByReference.get(item.referenceId);
    if (defaultCostCents === undefined) continue;

    const marker = `[seed:${input.invoiceId}:${item.id}]`;
    const existing = await tx.jobExpense.findFirst({
      where: {
        providerProfileId: input.providerProfileId,
        bookingId: input.bookingId,
        notes: { contains: marker },
      },
      select: { id: true },
    });
    if (existing) continue;

    await tx.jobExpense.create({
      data: {
        providerProfileId: input.providerProfileId,
        bookingId: input.bookingId,
        name: `Auto cost: ${item.name}`,
        amountCents: Math.round(defaultCostCents * Math.max(item.quantity, 1)),
        category: "other",
        source: "auto_seeded",
        notes: `${marker} Seeded from menu default cost.`,
        expenseDate,
      },
    });
  }
}

export async function createInvoiceForUser(
  userId: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same shape as request.json()
  raw: any,
  options: { draftedVia?: string | null } = {},
): Promise<RouteResult> {
  const provider = await prisma.providerProfile.findUnique({
    where: { userId: userId },
    select: { id: true },
  });
  if (!provider) return routeResult({ error: "Provider not found" }, 404);

  const access = await getProviderPlanAccess(userId);
  if (!hasProviderPlanFeature(access, "invoices")) {
    return routeResult({ error: "Invoices are not available on your plan" }, 403);
  }

  // Past the Free cap the invoice is still saved, as a draft that hasn't
  // counted yet. It counts (or is refused again) when it is sent.
  const cap = await checkDocumentCap("invoice", provider.id, access);

  const body = raw;

  // Prefilling from a quote loads it scoped to this provider, so it is verified.
  const quotePrefilled = Boolean(body.quoteId && !body.lineItems);
  if (quotePrefilled) {
    const quote = await prisma.quote.findFirst({
      where: { id: body.quoteId, providerProfileId: provider.id },
      include: { lineItems: { orderBy: { sortOrder: "asc" } } },
    });
    if (!quote) return routeResult({ error: "Quote not found" }, 404);

    body.customerName = body.customerName ?? quote.customerName;
    body.customerEmail = body.customerEmail ?? quote.customerEmail;
    body.customerPhone = body.customerPhone ?? quote.customerPhone;
    body.customerAddress =
      body.customerAddress ?? composeQuoteCustomerAddress(quote) ?? quote.customerAddress;
    body.customerId = body.customerId ?? quote.customerId;
    body.customerProfileId = body.customerProfileId ?? quote.customerProfileId;
    body.notes = body.notes ?? quote.notes;
    body.lineItems = quote.lineItems.map((li) => ({
      id: li.id,
      type: li.type,
      referenceId: li.referenceId,
      name: li.name,
      description: li.description,
      unitPriceCents: li.unitPriceCents,
      quantity: li.quantity,
      unitLabel: li.unitLabel,
      parentLineItemId: li.parentLineItemId,
    }));
  }

  const parsed = createInvoiceSchema.safeParse(body);
  if (!parsed.success) {
    return routeResult({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, 400);
  }

  const { lineItems, ...invoiceData } = parsed.data;

  if (invoiceData.quoteId && !quotePrefilled) {
    const ownedQuote = await prisma.quote.findFirst({
      where: { id: invoiceData.quoteId, providerProfileId: provider.id },
      select: { id: true },
    });
    if (!ownedQuote) return routeResult({ error: "Quote not found" }, 404);
  }
  if (invoiceData.bookingId) {
    const ownedBooking = await prisma.booking.findFirst({
      where: { id: invoiceData.bookingId, providerProfileId: provider.id },
      select: { id: true },
    });
    if (!ownedBooking) return routeResult({ error: "Job not found" }, 404);
  }
  const totals = computeInvoiceTotals(lineItems);

  // Parity with quotes: link or lazily create a CustomerProfile so
  // the invoice's customer is consistently resolvable. Never throws (degrades
  // to null), so it is safe to await before the transaction.
  const customerProfileId = await resolveCustomerProfileId({
    customerProfileId: invoiceData.customerProfileId,
    customerName: invoiceData.customerName,
    customerEmail: invoiceData.customerEmail,
    customerPhone: invoiceData.customerPhone,
    customerAddress: invoiceData.customerAddress,
  });
  const customerId = await resolveOrCreateCustomer({
    providerProfileId: provider.id,
    customerId: invoiceData.customerId,
    name: invoiceData.customerName,
    email: invoiceData.customerEmail,
    phone: invoiceData.customerPhone,
    addressLine1: invoiceData.customerAddress,
  });

  let invoice: { id: string; invoiceNumber: string; totalCents: number };
  try {
    invoice = await prisma.$transaction(async (tx) => {
      const updatedProvider = await tx.providerProfile.update({
        where: { id: provider.id },
        data: {
          nextInvoiceNumber: { increment: 1 },
          ...(cap.withinCap ? { invoicesUsedThisMonth: { increment: 1 } } : {}),
        },
      });

      const invoiceNumber = formatInvoiceNumber(updatedProvider.nextInvoiceNumber - 1);
      const token = generateInvoiceToken();

      const created = await tx.invoice.create({
        data: {
          providerProfileId: provider.id,
          customerId,
          customerProfileId: customerProfileId,
          customerName: invoiceData.customerName,
          customerEmail: invoiceData.customerEmail ?? null,
          customerPhone: invoiceData.customerPhone ?? null,
          customerAddress: invoiceData.customerAddress ?? null,
          invoiceNumber,
          status: "draft",
          subtotalCents: totals.subtotalCents,
          serviceFeeCents: totals.serviceFeeCents,
          totalCents: totals.totalCents,
          notes: invoiceData.notes ?? null,
          dueAt: parseInvoiceDueAt(invoiceData.dueAt),
          quoteId: invoiceData.quoteId ?? null,
          bookingId: invoiceData.bookingId ?? null,
          token,
          usageCountedAt: cap.withinCap ? new Date() : null,
          draftedVia: options.draftedVia ?? null,
        },
        include: {
          lineItems: {
            select: {
              id: true,
              type: true,
              referenceId: true,
              name: true,
              quantity: true,
            },
          },
        },
      });

      await persistNestedLineItems(tx, {
        lineItems,
        invoiceId: created.id,
        toDbType: toStoredLineItemType,
      });

      const lineItemsForCosts = await tx.invoiceLineItem.findMany({
        where: { invoiceId: created.id },
        select: {
          id: true,
          type: true,
          referenceId: true,
          name: true,
          quantity: true,
        },
      });

      if (created.bookingId) {
        await seedInvoiceJobCosts(tx, {
          providerProfileId: provider.id,
          bookingId: created.bookingId,
          invoiceId: created.id,
          lineItems: lineItemsForCosts,
          fallbackExpenseDate: created.createdAt,
        });
      }
      return {
        id: created.id,
        invoiceNumber: created.invoiceNumber,
        totalCents: created.totalCents,
      };
    });
  } catch (err) {
    // Surface a specific, logged error instead of a bare 500 with an empty body
    // (which the client showed as the generic "Failed to create invoice").
    console.error("[POST /api/invoices] failed to create invoice", err);
    return routeResult({ error: "We couldn't create this invoice. Please try again." }, 500);
  }

  if (!cap.withinCap) {
    return routeResult(
      {
        error: CAP_REACHED_MESSAGE.invoice,
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        totalCents: invoice.totalCents,
        upgrade: documentCapPayload({
          kind: "invoice",
          access,
          used: cap.used,
          cycleStart: cap.cycleStart,
          subjectName: invoiceData.customerName,
          documentId: invoice.id,
        }),
      },
      403,
    );
  }

  return routeResult(
    { id: invoice.id, invoiceNumber: invoice.invoiceNumber, totalCents: invoice.totalCents },
    201,
  );
}

export async function updateInvoiceDraftForUser(
  userId: string,
  id: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same shape as request.json()
  raw: any,
): Promise<RouteResult> {
  const provider = await prisma.providerProfile.findUnique({
    where: { userId: userId },
    select: { id: true },
  });
  if (!provider) return routeResult({ error: "Provider not found" }, 404);

  const invoice = await prisma.invoice.findFirst({
    where: { id, providerProfileId: provider.id },
  });
  if (!invoice) return routeResult({ error: "Invoice not found" }, 404);
  if (invoice.status !== "draft") {
    return routeResult({ error: "Only draft invoices can be edited" }, 400);
  }

  const body = raw;
  const parsed = updateInvoiceSchema.safeParse(body);
  if (!parsed.success) {
    return routeResult({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, 400);
  }

  const { lineItems, ...updateData } = parsed.data;

  if (updateData.customerId) {
    const ownedCustomer = await prisma.customer.findFirst({
      where: { id: updateData.customerId, providerProfileId: provider.id },
      select: { id: true },
    });
    if (!ownedCustomer) return routeResult({ error: "Customer not found" }, 404);
  }

  try {
    await prisma.$transaction(async (tx) => {
      const invoiceUpdate: Prisma.InvoiceUpdateInput = {};
      if (updateData.customerName !== undefined)
        invoiceUpdate.customerName = updateData.customerName;
      if (updateData.customerEmail !== undefined)
        invoiceUpdate.customerEmail = updateData.customerEmail;
      if (updateData.customerAddress !== undefined)
        invoiceUpdate.customerAddress = updateData.customerAddress;
      if (updateData.customerId !== undefined) {
        invoiceUpdate.customer = updateData.customerId
          ? { connect: { id: updateData.customerId } }
          : { disconnect: true };
      }
      if (updateData.notes !== undefined) invoiceUpdate.notes = updateData.notes;
      if (updateData.dueAt !== undefined) {
        invoiceUpdate.dueAt = parseInvoiceDueAt(updateData.dueAt);
      }

      if (lineItems) {
        await tx.invoiceLineItem.deleteMany({ where: { invoiceId: id } });
        await tx.invoiceLineItem.createMany({
          data: lineItems.map((item, idx) => ({
            invoiceId: id,
            type: toStoredLineItemType(item.type),
            referenceId: item.referenceId ?? null,
            name: item.name,
            description: item.description ?? null,
            unitPriceCents: item.unitPriceCents,
            quantity: item.quantity,
            unitLabel: item.unitLabel ?? null,
            lineTotalCents: Math.round(item.unitPriceCents * item.quantity),
            sortOrder: idx,
            // Invoices are stored flat; a quote-prefilled `parentLineItemId`
            // would reference a foreign id and violate the self-FK.
            parentLineItemId: null,
          })),
        });

        const totals = computeInvoiceTotals(lineItems);
        invoiceUpdate.subtotalCents = totals.subtotalCents;
        invoiceUpdate.serviceFeeCents = totals.serviceFeeCents;
        invoiceUpdate.totalCents = totals.totalCents;
      }

      await tx.invoice.update({ where: { id }, data: invoiceUpdate });
    });
  } catch (err) {
    console.error(`[PATCH /api/invoices/${id}] failed to update invoice`, err);
    return routeResult({ error: "We couldn't save this invoice. Please try again." }, 500);
  }

  return routeResult({ id }, 200);
}

/** Statuses an edit or a payment can still change. */
export const OPEN_INVOICE_STATUSES = ["draft", "sent", "viewed", "overdue"] as const;

export type OpenInvoiceEdit = {
  lineItems?: Array<{
    type: InvoiceLineItemInput["type"];
    referenceId?: string | null;
    name: string;
    description?: string | null;
    unitPriceCents: number;
    quantity: number;
    unitLabel?: string | null;
  }>;
  notes?: string | null;
  dueAt?: string | null;
  tipCents?: number;
  customerName?: string;
  customerEmail?: string | null;
  customerPhone?: string | null;
  customerAddress?: string | null;
  /** Linked only when the invoice has none yet; never moved. */
  customerId?: string;
  bookingId?: string;
};

export type OpenInvoiceEditResult =
  | { ok: true; invoiceId: string; changed: string[] }
  | { ok: false; status: number; code: "not_found" | "unsupported" | "invalid"; error: string };

/**
 * Edit an open invoice in place: the number and link stay the
 * same. Unlike updateInvoiceDraftForUser this also edits a sent invoice; a
 * changed total drops the stale Stripe checkout so the next pay click bills
 * the new amount. Paid and cancelled invoices are final.
 */
export async function editOpenInvoiceForProvider(
  providerProfileId: string,
  invoiceId: string,
  edit: OpenInvoiceEdit,
): Promise<OpenInvoiceEditResult> {
  const invoice = await prisma.invoice.findFirst({
    where: { id: invoiceId, providerProfileId },
    select: {
      id: true,
      status: true,
      totalCents: true,
      tipCents: true,
      customerId: true,
      bookingId: true,
    },
  });
  if (!invoice) return { ok: false, status: 404, code: "not_found", error: "Invoice not found" };
  if (!(OPEN_INVOICE_STATUSES as readonly string[]).includes(invoice.status)) {
    return {
      ok: false,
      status: 409,
      code: "unsupported",
      error: `This invoice is ${invoice.status} and can't be edited`,
    };
  }

  const totals = edit.lineItems ? computeInvoiceTotals(edit.lineItems) : null;
  if (totals && totals.totalCents < 0) {
    return { ok: false, status: 400, code: "invalid", error: "The total can't be negative" };
  }
  const nextTotal = totals?.totalCents ?? invoice.totalCents;

  let tipCents: number | undefined;
  if (edit.tipCents !== undefined) {
    const parsed = parseProviderTipCents(edit.tipCents, nextTotal);
    if (!parsed.ok) return { ok: false, status: 400, code: "invalid", error: parsed.error };
    tipCents = parsed.tipCents;
  }

  const changed: string[] = [];
  const data: Prisma.InvoiceUncheckedUpdateInput = {};
  if (totals) {
    data.subtotalCents = totals.subtotalCents;
    data.serviceFeeCents = totals.serviceFeeCents;
    data.totalCents = totals.totalCents;
    changed.push("lineItems");
    if (totals.totalCents !== invoice.totalCents && invoice.status !== "draft") {
      data.stripeCheckoutSessionId = null;
    }
  }
  if (tipCents !== undefined && tipCents !== invoice.tipCents) {
    data.tipCents = tipCents;
    changed.push("tipCents");
  }
  if (edit.notes !== undefined) {
    data.notes = edit.notes;
    changed.push("notes");
  }
  if (edit.dueAt !== undefined) {
    data.dueAt = parseInvoiceDueAt(edit.dueAt);
    changed.push("dueAt");
  }
  if (edit.customerName !== undefined) {
    data.customerName = edit.customerName;
    changed.push("customerName");
  }
  if (edit.customerEmail !== undefined) {
    data.customerEmail = edit.customerEmail;
    changed.push("customerEmail");
  }
  if (edit.customerPhone !== undefined) {
    data.customerPhone = edit.customerPhone;
    changed.push("customerPhone");
  }
  if (edit.customerAddress !== undefined) {
    data.customerAddress = edit.customerAddress;
    changed.push("customerAddress");
  }
  if (edit.customerId && !invoice.customerId) {
    data.customerId = edit.customerId;
    changed.push("customerId");
  }
  if (edit.bookingId && !invoice.bookingId) {
    data.bookingId = edit.bookingId;
    changed.push("bookingId");
  }

  try {
    await prisma.$transaction(async (tx) => {
      if (edit.lineItems) {
        await tx.invoiceLineItem.deleteMany({ where: { invoiceId } });
        await tx.invoiceLineItem.createMany({
          data: edit.lineItems.map((item, idx) => ({
            invoiceId,
            type: toStoredLineItemType(item.type),
            referenceId: item.referenceId ?? null,
            name: item.name,
            description: item.description ?? null,
            unitPriceCents: item.unitPriceCents,
            quantity: item.quantity,
            unitLabel: item.unitLabel ?? null,
            lineTotalCents: Math.round(item.unitPriceCents * item.quantity),
            sortOrder: idx,
            parentLineItemId: null,
          })),
        });
      }
      if (Object.keys(data).length > 0) {
        await tx.invoice.update({ where: { id: invoiceId }, data });
      }
    });
  } catch (err) {
    console.error(`[editOpenInvoiceForProvider] failed to update invoice ${invoiceId}`, err);
    return { ok: false, status: 500, code: "invalid", error: "We couldn't save this invoice" };
  }

  // A sent invoice already in QuickBooks is updated there. Never throws.
  if (invoice.status !== "draft" && changed.length > 0) {
    await queueQuickBooksSync(providerProfileId, "invoice_edited");
  }
  return { ok: true, invoiceId, changed };
}

type InvoiceMatchRow = {
  id: string;
  bookingId: string | null;
  customerId: string | null;
  createdAt: Date;
  lineItems: Array<{ type: LineItemType; referenceId: string | null; name: string }>;
};

/** Service keys of an invoice: menu ids when present, else lowercased names. */
export function invoiceServiceKeys(
  lineItems: Array<{ type: string; referenceId?: string | null; name: string }>,
): Set<string> {
  const services = lineItems.filter((item) => item.type === "service");
  const source = services.length > 0 ? services : lineItems;
  return new Set(
    source.map((item) =>
      item.referenceId ? `id:${item.referenceId}` : `name:${item.name.trim().toLowerCase()}`,
    ),
  );
}

export const OPEN_INVOICE_MATCH_DAYS = 14;

export type OpenInvoiceTarget =
  | { kind: "create" }
  | { kind: "edit"; invoiceId: string }
  | { kind: "ask"; invoiceIds: string[] };

/**
 * Which open invoice a Vinny invoice request means:
 * the booking's open invoice; else the customer's open invoice from the last
 * 14 days for the same service; else create. Several plausible targets, or
 * an older open invoice for the same customer, is a question for the owner.
 */
export async function findOpenInvoiceTarget(input: {
  providerProfileId: string;
  bookingId?: string | null;
  customerId: string;
  customerName: string;
  lineItems: Array<{ type: string; referenceId?: string | null; name: string }>;
  now?: Date;
}): Promise<OpenInvoiceTarget> {
  const select = {
    id: true,
    bookingId: true,
    customerId: true,
    createdAt: true,
    lineItems: { select: { type: true, referenceId: true, name: true } },
  } as const;
  const openStatuses = { in: [...OPEN_INVOICE_STATUSES] };

  if (input.bookingId) {
    const forBooking: InvoiceMatchRow[] = await prisma.invoice.findMany({
      where: {
        providerProfileId: input.providerProfileId,
        bookingId: input.bookingId,
        status: openStatuses,
      },
      select,
      orderBy: { createdAt: "asc" },
    });
    if (forBooking.length === 1) return { kind: "edit", invoiceId: forBooking[0]!.id };
    if (forBooking.length > 1) return { kind: "ask", invoiceIds: forBooking.map((row) => row.id) };
  }

  const forCustomer: InvoiceMatchRow[] = await prisma.invoice.findMany({
    where: {
      providerProfileId: input.providerProfileId,
      status: openStatuses,
      OR: [
        { customerId: input.customerId },
        { customerId: null, customerName: { equals: input.customerName, mode: "insensitive" } },
      ],
      // An invoice already tied to a different job is that job's invoice.
      ...(input.bookingId ? { bookingId: null } : {}),
    },
    select,
    orderBy: { createdAt: "asc" },
  });
  if (forCustomer.length === 0) return { kind: "create" };

  const now = input.now ?? new Date();
  const since = now.getTime() - OPEN_INVOICE_MATCH_DAYS * 86_400_000;
  const wanted = invoiceServiceKeys(input.lineItems);
  const recentSameService = forCustomer.filter(
    (row) =>
      row.createdAt.getTime() >= since &&
      [...invoiceServiceKeys(row.lineItems)].some((key) => wanted.has(key)),
  );

  if (recentSameService.length === 1) return { kind: "edit", invoiceId: recentSameService[0]!.id };
  if (recentSameService.length > 1) {
    return { kind: "ask", invoiceIds: recentSameService.map((row) => row.id) };
  }
  return { kind: "ask", invoiceIds: forCustomer.map((row) => row.id) };
}
