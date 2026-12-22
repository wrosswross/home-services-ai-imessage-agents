// Read-only autopay views for Vinny: who has a card on file,
// and which plans are past due. Village owns this state (public.*); comms
// only reads it, filtered by tenant.

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

export type CardOnFileRow = {
  customerName: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
  status: string;
};

export type PastDuePlanRow = {
  planName: string;
  customerName: string;
  failedInvoices: number;
  owedCents: number;
};

export async function listCardsOnFile(tenantId: string, limit = 50): Promise<CardOnFileRow[]> {
  const rows = await prisma.$queryRaw<
    Array<{
      customer_name: string;
      brand: string;
      last4: string;
      exp_month: number;
      exp_year: number;
      status: string;
    }>
  >(Prisma.sql`
    SELECT c.name AS customer_name, pm.brand, pm.last4, pm.exp_month, pm.exp_year,
           pm.status::text AS status
    FROM public.customer_payment_methods pm
    JOIN public.customers c ON c.id = pm.customer_id
    WHERE pm.provider_profile_id = ${tenantId}::uuid
      AND c.provider_profile_id = ${tenantId}::uuid
      AND pm.is_default = true
      AND pm.status::text <> 'detached'
    ORDER BY c.name ASC
    LIMIT ${limit}
  `);
  return rows.map((r) => ({
    customerName: r.customer_name,
    brand: r.brand,
    last4: r.last4,
    expMonth: Number(r.exp_month),
    expYear: Number(r.exp_year),
    status: r.status,
  }));
}

export async function listPastDuePlans(tenantId: string, limit = 50): Promise<PastDuePlanRow[]> {
  const rows = await prisma.$queryRaw<
    Array<{ plan_name: string; customer_name: string; failed_invoices: bigint; owed_cents: bigint }>
  >(Prisma.sql`
    SELECT COALESCE(NULLIF(sa.title, ''), ps.name, 'Plan') AS plan_name,
           c.name AS customer_name,
           COUNT(i.id) FILTER (WHERE i.autopay_status::text = 'failed') AS failed_invoices,
           COALESCE(SUM(i.total_cents), 0) AS owed_cents
    FROM public.service_agreements sa
    JOIN public.customers c ON c.id = sa.customer_id
    LEFT JOIN public.provider_services ps ON ps.id = sa.provider_service_id
    LEFT JOIN public.invoices i
      ON i.service_agreement_id = sa.id
     AND i.status::text NOT IN ('paid', 'cancelled', 'draft')
    WHERE sa.provider_profile_id = ${tenantId}::uuid
      AND sa.status::text = 'past_due'
    GROUP BY sa.id, sa.title, ps.name, c.name
    ORDER BY c.name ASC
    LIMIT ${limit}
  `);
  return rows.map((r) => ({
    planName: r.plan_name,
    customerName: r.customer_name,
    failedInvoices: Number(r.failed_invoices),
    owedCents: Number(r.owed_cents),
  }));
}
