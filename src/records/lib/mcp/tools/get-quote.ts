import { z } from "zod";
import { isUsableBookingCoord } from "@/records/lib/address/resolve-booking-coords";
import { prisma } from "@/records/lib/prisma";
import { getSiteUrl } from "@/records/lib/site-url";
import { getProviderPlanAccess } from "@/records/lib/tier/provider-access";
import { hasProviderPlanFeature } from "@/records/lib/tier/features";
import type { McpContext } from "@/records/lib/mcp/auth";
import { mcpError, mcpSuccess } from "@/records/lib/mcp/respond";
import { planDoesNotInclude } from "@/records/lib/mcp/write-support";

export const getQuoteInputSchema = {
  quoteId: z.string().uuid().describe("Quote UUID from list_quotes."),
};

export async function getQuote(ctx: McpContext, args: { quoteId: string }) {
  const access = await getProviderPlanAccess(ctx.userId);
  if (!hasProviderPlanFeature(access, "quotes")) {
    return planDoesNotInclude("Quotes");
  }

  const quote = await prisma.quote.findFirst({
    where: { id: args.quoteId, providerProfileId: ctx.providerProfileId },
    select: {
      id: true,
      customerId: true,
      customerName: true,
      customerEmail: true,
      customerPhone: true,
      addressLine1: true,
      city: true,
      state: true,
      zip: true,
      latitude: true,
      longitude: true,
      status: true,
      subtotalCents: true,
      serviceFeeCents: true,
      totalCents: true,
      notes: true,
      declineReason: true,
      token: true,
      validUntil: true,
      sentAt: true,
      viewedAt: true,
      respondedAt: true,
      createdAt: true,
      lineItems: {
        orderBy: { sortOrder: "asc" },
        select: {
          id: true,
          type: true,
          name: true,
          description: true,
          unitPriceCents: true,
          quantity: true,
          unitLabel: true,
          lineTotalCents: true,
          parentLineItemId: true,
        },
      },
      invoices: { select: { id: true, invoiceNumber: true, status: true } },
    },
  });

  if (!quote) {
    return mcpError("Quote not found.", { quoteId: args.quoteId });
  }

  return mcpSuccess({
    summary: `Quote for ${quote.customerName}: ${quote.status}, ${quote.lineItems.length} line item${quote.lineItems.length === 1 ? "" : "s"}, total ${quote.totalCents} cents.`,
    quote: {
      id: quote.id,
      customerId: quote.customerId,
      customerName: quote.customerName,
      customerEmail: quote.customerEmail,
      customerPhone: quote.customerPhone,
      jobAddress: {
        addressLine1: quote.addressLine1,
        city: quote.city,
        state: quote.state,
        zip: quote.zip,
        // Sending needs map coordinates; without them, fix the address first.
        verified: isUsableBookingCoord(
          quote.latitude == null ? null : Number(quote.latitude),
          quote.longitude == null ? null : Number(quote.longitude),
        ),
      },
      status: quote.status,
      subtotalCents: quote.subtotalCents,
      serviceFeeCents: quote.serviceFeeCents,
      totalCents: quote.totalCents,
      notes: quote.notes,
      declineReason: quote.declineReason,
      // See get-invoice.
      publicUrl: `${getSiteUrl()}/quotes/${quote.token}?preview=1`,
      customerLink: `${getSiteUrl()}/quotes/${quote.token}`,
      validUntil: quote.validUntil?.toISOString() ?? null,
      sentAt: quote.sentAt?.toISOString() ?? null,
      viewedAt: quote.viewedAt?.toISOString() ?? null,
      respondedAt: quote.respondedAt?.toISOString() ?? null,
      createdAt: quote.createdAt.toISOString(),
      lineItems: quote.lineItems,
      invoices: quote.invoices,
    },
  });
}
