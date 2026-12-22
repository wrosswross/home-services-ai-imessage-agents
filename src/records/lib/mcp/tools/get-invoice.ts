import { z } from "zod";
import { prisma } from "@/records/lib/prisma";
import { getSiteUrl } from "@/records/lib/site-url";
import { getProviderPlanAccess } from "@/records/lib/tier/provider-access";
import { hasProviderPlanFeature } from "@/records/lib/tier/features";
import type { McpContext } from "@/records/lib/mcp/auth";
import { mcpError, mcpSuccess } from "@/records/lib/mcp/respond";
import { planDoesNotInclude } from "@/records/lib/mcp/write-support";

export const getInvoiceInputSchema = {
  invoiceId: z.string().uuid().describe("Invoice UUID from list_invoices."),
};

export async function getInvoice(ctx: McpContext, args: { invoiceId: string }) {
  const access = await getProviderPlanAccess(ctx.userId);
  if (!hasProviderPlanFeature(access, "invoices")) {
    return planDoesNotInclude("Invoices");
  }

  const invoice = await prisma.invoice.findFirst({
    where: { id: args.invoiceId, providerProfileId: ctx.providerProfileId },
    select: {
      id: true,
      invoiceNumber: true,
      customerId: true,
      customerName: true,
      customerEmail: true,
      customerPhone: true,
      status: true,
      subtotalCents: true,
      serviceFeeCents: true,
      totalCents: true,
      tipCents: true,
      paymentSource: true,
      notes: true,
      quoteId: true,
      bookingId: true,
      token: true,
      sentAt: true,
      viewedAt: true,
      dueAt: true,
      paidAt: true,
      sendFailedAt: true,
      sendLastError: true,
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
    },
  });

  if (!invoice) {
    return mcpError("Invoice not found.", { invoiceId: args.invoiceId });
  }

  const now = new Date();
  const isOverdue =
    invoice.status === "overdue" ||
    ((invoice.status === "sent" || invoice.status === "viewed") &&
      invoice.dueAt !== null &&
      invoice.dueAt < now);

  return mcpSuccess({
    summary: `Invoice ${invoice.invoiceNumber} for ${invoice.customerName}: ${invoice.status}${isOverdue ? " (overdue)" : ""}, total ${invoice.totalCents} cents.`,
    invoice: {
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      customerId: invoice.customerId,
      customerName: invoice.customerName,
      customerEmail: invoice.customerEmail,
      customerPhone: invoice.customerPhone,
      status: invoice.status,
      isOverdue,
      subtotalCents: invoice.subtotalCents,
      serviceFeeCents: invoice.serviceFeeCents,
      totalCents: invoice.totalCents,
      tipCents: invoice.tipCents,
      paymentSource: invoice.paymentSource,
      notes: invoice.notes,
      quoteId: invoice.quoteId,
      jobId: invoice.bookingId,
      // The owner's view link never counts as the customer opening it;
      // customerLink is the one to forward (its first open marks a draft sent).
      publicUrl: `${getSiteUrl()}/invoices/${invoice.token}?preview=1`,
      customerLink: `${getSiteUrl()}/invoices/${invoice.token}`,
      sentAt: invoice.sentAt?.toISOString() ?? null,
      viewedAt: invoice.viewedAt?.toISOString() ?? null,
      dueAt: invoice.dueAt?.toISOString() ?? null,
      paidAt: invoice.paidAt?.toISOString() ?? null,
      lastSendFailure: invoice.sendFailedAt
        ? { at: invoice.sendFailedAt.toISOString(), error: invoice.sendLastError }
        : null,
      createdAt: invoice.createdAt.toISOString(),
      lineItems: invoice.lineItems,
    },
  });
}
