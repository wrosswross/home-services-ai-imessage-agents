// Lifetime revenue, jobs (done and upcoming) and balance for one customer, as the Customers
// tab shows them (src/lib/customers/directory-reconciliation.ts), so Vinny's
// "this customer" card never disagrees with that screen.

import { loadCustomerDirectory } from "@/records/lib/customers/directory";
import { contractError, contractResult, type InternalTenant } from "@/records/lib/internal-comms/route";
import type { RouteResult } from "@/records/lib/server/route-result";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `id` is a CRM customer id or a customer profile id, whichever comms has. */
export async function getCustomerTotalsForTenant(
  tenant: InternalTenant,
  id: string | null,
): Promise<RouteResult> {
  if (!id || !UUID_RE.test(id)) return contractError("invalid", "id must be a customer id", 400);
  const directory = await loadCustomerDirectory(tenant.providerProfileId);
  const row = directory.customers.find(
    (c) => c.id === id || c.customerId === id || c.customerProfileId === id,
  );
  if (!row) return contractError("not_found", "Customer not found", 404);
  return contractResult({
    id: row.id,
    customerId: row.customerId,
    customerProfileId: row.customerProfileId,
    jobsCount: row.jobsCount,
    doneJobsCount: row.doneJobsCount,
    upcomingJobsCount: row.upcomingJobsCount,
    lifetimeCents: row.totalCents,
    owedCents: row.unpaidCents,
    lastJobAt: row.lastJobAt,
  });
}
