// Read-only lookups for the invoice a provider means ("Georgia's invoice",
// "VLG-0032"). Writes go through Village's records routes, never here.

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

export type OpenInvoiceRow = {
  id: string;
  invoiceNumber: string;
  customerName: string;
  status: string;
  totalCents: number;
  createdAt: Date;
};

/** Draft, sent, viewed or overdue: the invoices an edit or a payment can still change. */
export async function findOpenInvoices(
  tenantId: string,
  query: { invoiceNumber?: string | null; customerName?: string | null },
): Promise<OpenInvoiceRow[]> {
  const number = query.invoiceNumber?.trim();
  const name = query.customerName?.trim();
  if (!number && !name) return [];
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      invoice_number: string;
      customer_name: string;
      status: string;
      total_cents: number;
      created_at: Date;
    }>
  >(Prisma.sql`
    SELECT id, invoice_number, customer_name, status::text AS status, total_cents, created_at
    FROM public.invoices
    WHERE provider_profile_id = ${tenantId}::uuid
      AND status IN ('draft', 'sent', 'viewed', 'overdue')
      AND ${
        number
          ? Prisma.sql`lower(invoice_number) = lower(${number})`
          : // Whole words: "Ann" must not match Joanne's invoice.
            Prisma.sql`customer_name ~* ${`(^|\s)${(name ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\s|$)`}`
      }
    ORDER BY created_at DESC
    LIMIT 10
  `);
  return rows.map((row) => ({
    id: row.id,
    invoiceNumber: row.invoice_number,
    customerName: row.customer_name,
    status: row.status,
    totalCents: Number(row.total_cents),
    createdAt: row.created_at,
  }));
}

export function formatCents(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
  }).format(cents / 100);
}

/** "VLG-0031 ($100 draft from Oct 26)" for an ask. */
export function describeInvoiceChoice(row: {
  invoiceNumber: string;
  totalCents: number;
  status: string;
  createdAt: Date | string;
}): string {
  const created = new Date(row.createdAt);
  const day = Number.isNaN(created.getTime())
    ? ""
    : ` from ${created.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`;
  return `${row.invoiceNumber} (${formatCents(row.totalCents)} ${row.status}${day})`;
}
