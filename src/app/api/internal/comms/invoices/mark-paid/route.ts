import type { NextRequest } from "next/server";

import { markInvoicePaidForTenant } from "@/records/lib/internal-comms/invoices";
import { authorizeInternalRequest, readJsonBody, runIdempotent } from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

/**
 * Comms-owned agents request a public.* payment transition through Village.
 * This keeps the write and the canonical invoice-paid event in one owner.
 * recordOnDraft marks a never-sent draft paid with no
 * customer message. Idempotency-Key is optional here so the existing comms
 * caller keeps working.
 */
export async function POST(request: NextRequest) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  const body = await readJsonBody(request);
  return runIdempotent(
    request,
    { tenant: auth.tenant, scope: "invoices.mark-paid", required: false },
    () => markInvoicePaidForTenant(auth.tenant, body),
  );
}
