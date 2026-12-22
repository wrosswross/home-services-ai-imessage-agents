// Quote create and draft update, shared by the quote API routes and the MCP write tools.
import { prisma } from "@/records/lib/prisma";
import {
  createQuoteSchema,
  updateQuoteSchema,
  computeQuoteTotals,
  generateToken,
  zodFieldErrors,
  toDbLineItemType,
} from "@/records/lib/validations/quote";
import { persistNestedLineItems } from "@/records/lib/builders/line-items";
import { hasProviderPlanFeature } from "@/records/lib/tier/features";
import { getProviderPlanAccess } from "@/records/lib/tier/provider-access";
import {
  CAP_REACHED_MESSAGE,
  checkDocumentCap,
  documentCapPayload,
} from "@/records/lib/billing/document-usage";
import { resolveCustomerProfileId } from "@/records/lib/quotes/resolve-customer-profile";
import { resolveOrCreateCustomer } from "@/records/lib/customers/resolve-or-create";
import { quoteAddressWriteFields } from "@/records/lib/quotes/quote-address";
import { Prisma } from "@/records/db/client";
import { routeResult, type RouteResult } from "@/records/lib/server/route-result";

export async function createQuoteForUser(
  userId: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same shape as request.json()
  raw: any,
  options: { draftedVia?: string | null } = {},
): Promise<RouteResult> {
  const provider = await prisma.providerProfile.findUnique({
    where: { userId: userId },
    select: { id: true },
  });
  if (!provider) return routeResult({ error: "Provider profile not found" }, 404);

  const access = await getProviderPlanAccess(userId);
  if (!hasProviderPlanFeature(access, "quotes")) {
    return routeResult({ error: "Quotes are not available on your plan" }, 403);
  }

  // Past the Free cap the quote is still saved, as a draft that hasn't counted
  // yet. It counts (or is refused again) when it is sent.
  const cap = await checkDocumentCap("quote", provider.id, access);

  const body = raw;
  const parsed = createQuoteSchema.safeParse(body);
  if (!parsed.success) {
    return routeResult(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid input",
        fieldErrors: zodFieldErrors(parsed.error),
      },
      400,
    );
  }

  const { lineItems, ...quoteData } = parsed.data;
  const totals = computeQuoteTotals(lineItems);
  const token = generateToken();
  const address = quoteAddressWriteFields(quoteData);

  // Link (or create) a CustomerProfile so the accepted quote can be booked
  // even if the homeowner never signs up.
  const customerProfileId = await resolveCustomerProfileId({
    customerProfileId: quoteData.customerProfileId,
    customerName: quoteData.customerName,
    customerEmail: quoteData.customerEmail,
    customerPhone: quoteData.customerPhone,
    customerAddress: address.customerAddress,
  });
  const customerId = await resolveOrCreateCustomer({
    providerProfileId: provider.id,
    customerId: quoteData.customerId,
    name: quoteData.customerName,
    email: quoteData.customerEmail,
    phone: quoteData.customerPhone,
    addressLine1: address.addressLine1,
    city: address.city,
    state: address.state,
    zip: address.zip,
    latitude: address.latitude,
    longitude: address.longitude,
  });

  if (cap.withinCap) {
    await prisma.providerProfile.update({
      where: { id: provider.id },
      data: { estimatesUsedThisMonth: { increment: 1 } },
    });
  }

  const quote = await prisma.$transaction(async (tx) => {
    const created = await tx.quote.create({
      data: {
        providerProfileId: provider.id,
        customerName: quoteData.customerName,
        customerEmail: quoteData.customerEmail ?? null,
        customerPhone: quoteData.customerPhone ?? null,
        customerAddress: address.customerAddress,
        addressLine1: address.addressLine1,
        addressLine2: address.addressLine2,
        city: address.city,
        state: address.state,
        zip: address.zip,
        latitude: address.latitude,
        longitude: address.longitude,
        customerId,
        customerProfileId,
        estimatedDurationMin: quoteData.estimatedDurationMin ?? null,
        notes: quoteData.notes ?? null,
        validUntil: quoteData.validUntil ? new Date(quoteData.validUntil) : null,
        ...(quoteData.planOffer
          ? { planOffer: quoteData.planOffer as unknown as Prisma.InputJsonValue }
          : {}),
        token,
        subtotalCents: totals.subtotalCents,
        serviceFeeCents: totals.serviceFeeCents,
        totalCents: totals.totalCents,
        usageCountedAt: cap.withinCap ? new Date() : null,
        draftedVia: options.draftedVia ?? null,
      },
    });

    await persistNestedLineItems(tx, {
      lineItems,
      quoteId: created.id,
      toDbType: toDbLineItemType,
    });

    // Do not attach booking.quoteId on draft create. Attachment happens when
    // the quote is sent (see attachBookingToQuote) so abandoned drafts do not
    // sticky-link the Requested pipeline card.

    return created;
  });

  if (!cap.withinCap) {
    return routeResult(
      {
        error: CAP_REACHED_MESSAGE.quote,
        id: quote.id,
        token: quote.token,
        upgrade: documentCapPayload({
          kind: "quote",
          access,
          used: cap.used,
          cycleStart: cap.cycleStart,
          subjectName: quoteData.customerName,
          documentId: quote.id,
        }),
      },
      403,
    );
  }

  return routeResult({ id: quote.id, token: quote.token }, 201);
}

/** Quotes still out with the customer: an agent's correction edits these in place. */
export const OPEN_QUOTE_STATUSES = ["draft", "sent", "viewed"] as const;

export async function updateQuoteDraftForUser(
  userId: string,
  id: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same shape as request.json()
  raw: any,
  /**
   * Agents fix a sent quote in place (same link, nothing re-sent), like an
   * invoice. The dashboard's editor stays drafts-only.
   */
  options: { allowSent?: boolean } = {},
): Promise<RouteResult> {
  const provider = await prisma.providerProfile.findUnique({
    where: { userId: userId },
    select: { id: true },
  });
  if (!provider) return routeResult({ error: "Provider not found" }, 404);

  const quote = await prisma.quote.findFirst({
    where: { id, providerProfileId: provider.id },
  });
  if (!quote) return routeResult({ error: "Quote not found" }, 404);
  const editable = options.allowSent
    ? (OPEN_QUOTE_STATUSES as readonly string[]).includes(quote.status)
    : quote.status === "draft";
  if (!editable) {
    return routeResult(
      {
        error: options.allowSent
          ? `This quote is ${quote.status}, so it can't be changed. Draft a new one if needed.`
          : "Only draft quotes can be edited",
      },
      400,
    );
  }

  const body = raw;
  const parsed = updateQuoteSchema.safeParse(body);
  if (!parsed.success) {
    return routeResult(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid input",
        fieldErrors: zodFieldErrors(parsed.error),
      },
      400,
    );
  }

  const { lineItems, ...updateData } = parsed.data;

  // A sent quote's link is already with this customer; it never moves to another one.
  if (
    quote.status !== "draft" &&
    updateData.customerId !== undefined &&
    updateData.customerId !== quote.customerId
  ) {
    return routeResult(
      { error: "A sent quote can't move to another customer. Draft a new one for them." },
      400,
    );
  }

  if (updateData.customerId) {
    const ownedCustomer = await prisma.customer.findFirst({
      where: { id: updateData.customerId, providerProfileId: provider.id },
      select: { id: true },
    });
    if (!ownedCustomer) return routeResult({ error: "Customer not found" }, 404);
  }

  const editableStatuses = options.allowSent ? [...OPEN_QUOTE_STATUSES] : ["draft" as const];
  const stillEditable = await prisma.$transaction(async (tx) => {
    // Re-check the status under a row lock: a customer who accepts while this
    // edit is in flight must not end up with changed lines on an accepted quote.
    const locked = await tx.quote.updateMany({
      where: { id, status: { in: editableStatuses } },
      data: { updatedAt: new Date() },
    });
    if (locked.count === 0) return false;
    const quoteUpdate: Prisma.QuoteUpdateInput = {};
    if (updateData.customerName !== undefined) quoteUpdate.customerName = updateData.customerName;
    if (updateData.customerEmail !== undefined)
      quoteUpdate.customerEmail = updateData.customerEmail;
    if (updateData.customerPhone !== undefined)
      quoteUpdate.customerPhone = updateData.customerPhone;
    const addressTouched =
      updateData.customerAddress !== undefined ||
      updateData.addressLine1 !== undefined ||
      updateData.addressLine2 !== undefined ||
      updateData.city !== undefined ||
      updateData.state !== undefined ||
      updateData.zip !== undefined ||
      updateData.latitude !== undefined ||
      updateData.longitude !== undefined;
    if (addressTouched) {
      const address = quoteAddressWriteFields({
        addressLine1:
          updateData.addressLine1 !== undefined ? updateData.addressLine1 : quote.addressLine1,
        addressLine2:
          updateData.addressLine2 !== undefined ? updateData.addressLine2 : quote.addressLine2,
        city: updateData.city !== undefined ? updateData.city : quote.city,
        state: updateData.state !== undefined ? updateData.state : quote.state,
        zip: updateData.zip !== undefined ? updateData.zip : quote.zip,
        latitude:
          updateData.latitude !== undefined
            ? updateData.latitude
            : quote.latitude == null
              ? null
              : Number(quote.latitude),
        longitude:
          updateData.longitude !== undefined
            ? updateData.longitude
            : quote.longitude == null
              ? null
              : Number(quote.longitude),
        customerAddress:
          updateData.customerAddress !== undefined
            ? updateData.customerAddress
            : quote.customerAddress,
      });
      quoteUpdate.customerAddress = address.customerAddress;
      quoteUpdate.addressLine1 = address.addressLine1;
      quoteUpdate.addressLine2 = address.addressLine2;
      quoteUpdate.city = address.city;
      quoteUpdate.state = address.state;
      quoteUpdate.zip = address.zip;
      quoteUpdate.latitude = address.latitude;
      quoteUpdate.longitude = address.longitude;
    }
    if (updateData.customerId !== undefined) {
      quoteUpdate.customer = updateData.customerId
        ? { connect: { id: updateData.customerId } }
        : { disconnect: true };
    }
    if (updateData.estimatedDurationMin !== undefined)
      quoteUpdate.estimatedDurationMin = updateData.estimatedDurationMin;
    if (updateData.notes !== undefined) quoteUpdate.notes = updateData.notes;
    if (updateData.validUntil !== undefined) {
      quoteUpdate.validUntil = updateData.validUntil ? new Date(updateData.validUntil) : null;
    }
    if (updateData.planOffer !== undefined) {
      quoteUpdate.planOffer = updateData.planOffer
        ? (updateData.planOffer as unknown as Prisma.InputJsonValue)
        : Prisma.DbNull;
    }

    if (lineItems) {
      await tx.quoteLineItem.deleteMany({ where: { quoteId: id } });
      await persistNestedLineItems(tx, {
        lineItems,
        quoteId: id,
        toDbType: toDbLineItemType,
      });

      const totals = computeQuoteTotals(lineItems);
      quoteUpdate.subtotalCents = totals.subtotalCents;
      quoteUpdate.serviceFeeCents = totals.serviceFeeCents;
      quoteUpdate.totalCents = totals.totalCents;
    }

    await tx.quote.update({ where: { id }, data: quoteUpdate });
    return true;
  });
  if (!stillEditable) {
    return routeResult(
      {
        error:
          "This quote changed status while saving (the customer may have answered). Nothing was changed.",
      },
      409,
    );
  }

  return routeResult({ id }, 200);
}

/**
 * Take a quote back (corrections track). Its page then says it was withdrawn
 * and it can't be accepted. An accepted quote is a booked job: cancel the job
 * instead. Never messages the customer.
 */
export async function withdrawQuoteForProvider(input: {
  providerProfileId: string;
  actorUserId: string;
  quoteId: string;
  reason: string;
  via: string;
}): Promise<
  | { ok: true; withdrawn: boolean; quote: { id: string; status: string; token: string } }
  | { ok: false; status: 404 | 409; error: string }
> {
  const quote = await prisma.quote.findFirst({
    where: { id: input.quoteId, providerProfileId: input.providerProfileId },
    select: { id: true, status: true, token: true },
  });
  if (!quote) return { ok: false, status: 404, error: "Quote not found" };
  if (quote.status === "withdrawn") return { ok: true, withdrawn: false, quote };
  if (quote.status === "accepted") {
    return {
      ok: false,
      status: 409,
      error: "The customer already accepted this quote. Cancel or change the job instead.",
    };
  }
  if (quote.status === "declined") {
    return { ok: false, status: 409, error: "The customer already declined this quote." };
  }
  const previousStatus = quote.status;
  const updated = await prisma.$transaction(async (tx) => {
    // Only an open quote is withdrawn: a customer who accepts at the same
    // moment keeps their accepted quote.
    const moved = await tx.quote.updateMany({
      where: { id: quote.id, status: { in: [...OPEN_QUOTE_STATUSES] } },
      data: { status: "withdrawn" },
    });
    if (moved.count === 0) return null;
    await tx.auditLog.create({
      data: {
        actorUserId: input.actorUserId,
        action: "quote.withdrawn",
        targetType: "quote",
        targetId: quote.id,
        metadata: { reason: input.reason, previousStatus, via: input.via },
      },
    });
    return { id: quote.id, status: "withdrawn" as const, token: quote.token };
  });
  if (!updated) {
    return {
      ok: false,
      status: 409,
      error: "The customer answered this quote just now, so it wasn't withdrawn.",
    };
  }
  return { ok: true, withdrawn: true, quote: updated };
}
