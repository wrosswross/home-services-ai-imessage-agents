import type { NextRequest } from "next/server";

import { createJobForTenant } from "@/records/lib/internal-comms/jobs";
import { authorizeInternalRequest, readJsonBody, runIdempotent } from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

/**
 * Create a job (booking + first job day + CRM customer link).
 * Never notifies anyone; comms decides about a notice through its gateway.
 * 409 possible_duplicate and 422 needs_confirmation ask the owner
 * first; resend with confirmDuplicate / confirmUnusual.
 */
export async function POST(request: NextRequest) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  const body = await readJsonBody(request);
  return runIdempotent(request, { tenant: auth.tenant, scope: "jobs.create" }, () =>
    createJobForTenant(auth.tenant, body),
  );
}
