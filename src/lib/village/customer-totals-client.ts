// Lifetime revenue, jobs (done and upcoming) and balance for one customer, read from the
// Customers tab's own definitions in village
// (GET /api/internal/comms/customers/totals), so the "this customer" card and
// that screen always agree. Shape pinned by village's fixture
// customers.totals.200.json.

import { z } from "zod";

import { logger } from "@/lib/logger";
import { callRecords } from "@/lib/village/records-client";

export const CustomerTotalsSchema = z.object({
  id: z.string(),
  jobsCount: z.number().int().nonnegative(),
  doneJobsCount: z.number().int().nonnegative(),
  upcomingJobsCount: z.number().int().nonnegative(),
  lifetimeCents: z.number().int(),
  owedCents: z.number().int(),
});

export type CustomerTotals = z.infer<typeof CustomerTotalsSchema>;

/** Totals for a CRM customer id or profile id; null when Village cannot answer. */
export async function getCustomerTotals(tenantId: string, id: string): Promise<CustomerTotals | null> {
  const res = await callRecords({
    tenantId,
    method: "GET",
    path: `/customers/totals?id=${encodeURIComponent(id)}`,
  });
  if (!res.ok) {
    logger.warn("customer_totals.unavailable", { code: res.code, status: res.status });
    return null;
  }
  const parsed = CustomerTotalsSchema.safeParse(res.body);
  if (!parsed.success) {
    logger.error("customer_totals.bad_reply", { issues: parsed.error.issues.length });
    return null;
  }
  return parsed.data;
}
