import type { NextRequest } from "next/server";

import { upsertInvoiceForTenant } from "@/records/lib/internal-comms/invoices";
import { authorizeInternalRequest, readJsonBody, runIdempotent } from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

/**
 * Create or edit the open invoice for a job or customer.
 * 409 needs_choice lists the open invoices to ask the owner about.
 */
export async function POST(request: NextRequest) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  const body = await readJsonBody(request);
  return runIdempotent(request, { tenant: auth.tenant, scope: "invoices.upsert" }, () =>
    upsertInvoiceForTenant(auth.tenant, body),
  );
}
