// Read-only view of a quote or invoice for the sending rules.
// Village owns these rows; comms only reads them here.

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { isAutopayChargePending } from "@/lib/sending/not-sendable";

export type DocumentKind = "invoice" | "quote";

export type SendableDocument = {
  kind: DocumentKind;
  id: string;
  token: string;
  status: string;
  /** VLG-0035 for invoices; null for quotes. */
  number: string | null;
  totalCents: number;
  customerName: string;
  customerPhone: string | null;
  customerEmail: string | null;
  customerId: string | null;
  bookingId: string | null;
  createdAt: Date;
  /** An invoice Village is charging to the saved card: not sendable. */
  autopayPending: boolean;
};

type Row = {
  id: string;
  token: string;
  status: string;
  number: string | null;
  total_cents: number;
  customer_name: string | null;
  customer_phone: string | null;
  customer_email: string | null;
  customer_id: string | null;
  booking_id: string | null;
  created_at: Date;
  paid_at: Date | null;
  autopay_status: string | null;
  autopay_attempt_count: number | null;
  autopay_next_attempt_at: Date | null;
  autopay_last_decline_code: string | null;
};

export async function loadSendableDocument(
  tenantId: string,
  kind: DocumentKind,
  by: { token: string } | { id: string },
): Promise<SendableDocument | null> {
  const match = "token" in by ? Prisma.sql`token = ${by.token}` : Prisma.sql`id = ${by.id}::uuid`;
  const rows =
    kind === "invoice"
      ? await prisma.$queryRaw<Row[]>(Prisma.sql`
          SELECT id, token, status::text AS status, invoice_number AS number, total_cents,
                 customer_name, customer_phone, customer_email, customer_id, booking_id, created_at,
                 paid_at, autopay_status::text AS autopay_status, autopay_attempt_count,
                 autopay_next_attempt_at, autopay_last_decline_code
          FROM public.invoices
          WHERE ${match} AND provider_profile_id = ${tenantId}::uuid
          LIMIT 1`)
      : await prisma.$queryRaw<Row[]>(Prisma.sql`
          SELECT id, token, status::text AS status, NULL::text AS number, total_cents,
                 customer_name, customer_phone, customer_email, customer_id, NULL::uuid AS booking_id, created_at,
                 NULL::timestamptz AS paid_at, NULL::text AS autopay_status,
                 NULL::int AS autopay_attempt_count, NULL::timestamptz AS autopay_next_attempt_at,
                 NULL::text AS autopay_last_decline_code
          FROM public.quotes
          WHERE ${match} AND provider_profile_id = ${tenantId}::uuid
          LIMIT 1`);
  const row = rows[0];
  if (!row) return null;
  return {
    kind,
    id: row.id,
    token: row.token,
    status: row.status,
    number: row.number,
    totalCents: Number(row.total_cents),
    customerName: row.customer_name?.trim() || "your customer",
    customerPhone: row.customer_phone?.trim() || null,
    customerEmail: row.customer_email?.trim() || null,
    customerId: row.customer_id,
    bookingId: row.booking_id,
    createdAt: row.created_at,
    autopayPending:
      kind === "invoice" &&
      isAutopayChargePending({
        status: row.status,
        paid_at: row.paid_at ?? null,
        autopay_status: row.autopay_status ?? null,
        autopay_attempt_count: row.autopay_attempt_count ?? null,
        autopay_next_attempt_at: row.autopay_next_attempt_at ?? null,
        autopay_last_decline_code: row.autopay_last_decline_code ?? null,
      }),
  };
}
