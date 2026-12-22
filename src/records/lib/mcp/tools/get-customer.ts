import { z } from "zod";
import { prisma } from "@/records/lib/prisma";
import type { McpContext } from "@/records/lib/mcp/auth";
import { formatMcpAddress, formatMcpJobTime } from "@/records/lib/mcp/format";
import { mcpError, mcpSuccess } from "@/records/lib/mcp/respond";

const OPEN_QUOTE_STATUSES = ["draft", "sent", "viewed"] as const;
const OPEN_INVOICE_STATUSES = ["draft", "sent", "viewed", "overdue"] as const;

export const getCustomerInputSchema = {
  customerId: z.string().uuid().describe("CRM Customer UUID for the authenticated provider."),
};

export async function getCustomer(ctx: McpContext, args: { customerId: string }) {
  const customer = await prisma.customer.findFirst({
    where: {
      id: args.customerId,
      providerProfileId: ctx.providerProfileId,
    },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      addressLine1: true,
      city: true,
      state: true,
      zip: true,
      notes: true,
    },
  });

  if (!customer) {
    return mcpError("Customer not found.", { customerId: args.customerId });
  }

  const bookingWhere = {
    providerProfileId: ctx.providerProfileId,
    quote: { customerId: customer.id },
  };

  const [recentBookings, jobsCount, openQuotesCount, openInvoicesCount, invoiceTotal] =
    await Promise.all([
      prisma.booking.findMany({
        where: bookingWhere,
        orderBy: { scheduledAt: "desc" },
        take: 10,
        select: {
          id: true,
          status: true,
          scheduledAt: true,
          addressLine1: true,
          city: true,
          state: true,
          zip: true,
          serviceOffering: {
            select: { serviceCategory: { select: { name: true } } },
          },
        },
      }),
      prisma.booking.count({ where: bookingWhere }),
      prisma.quote.count({
        where: {
          providerProfileId: ctx.providerProfileId,
          customerId: customer.id,
          status: { in: [...OPEN_QUOTE_STATUSES] },
        },
      }),
      prisma.invoice.count({
        where: {
          providerProfileId: ctx.providerProfileId,
          customerId: customer.id,
          status: { in: [...OPEN_INVOICE_STATUSES] },
        },
      }),
      prisma.invoice.aggregate({
        where: {
          providerProfileId: ctx.providerProfileId,
          customerId: customer.id,
          status: "paid",
        },
        _sum: { totalCents: true, refundedCents: true },
      }),
    ]);

  const recentJobs = recentBookings.map((b) => ({
    id: b.id,
    status: b.status,
    ...formatMcpJobTime(b.scheduledAt, ctx.timezone),
    service: b.serviceOffering?.serviceCategory?.name ?? "Job",
    address: formatMcpAddress(b),
  }));

  const lastJobAt = recentJobs[0]?.scheduledAt ?? null;
  // Refunds reduce what the customer paid.
  const totalCents = (invoiceTotal._sum.totalCents ?? 0) - (invoiceTotal._sum.refundedCents ?? 0);

  return mcpSuccess({
    summary: `${customer.name}: ${jobsCount} job${jobsCount === 1 ? "" : "s"}, ${openQuotesCount} open quote${openQuotesCount === 1 ? "" : "s"}, ${openInvoicesCount} open invoice${openInvoicesCount === 1 ? "" : "s"}.`,
    customer: {
      id: customer.id,
      name: customer.name,
      email: customer.email,
      phone: customer.phone,
      addressLine1: customer.addressLine1,
      city: customer.city,
      state: customer.state,
      zip: customer.zip,
      notes: customer.notes,
      address: formatMcpAddress(customer),
      jobsCount,
      lastJobAt,
      totalCents,
      openQuotesCount,
      openInvoicesCount,
    },
    recentJobs,
  });
}
