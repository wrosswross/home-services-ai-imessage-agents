import type { NextRequest } from "next/server";

import { getLeadFunnelForTenant } from "@/records/lib/internal-comms/lead-funnel";
import { authorizeInternalRequest, toResponse } from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

/** Leads this month so far: funnel, by source, why leads closed. Read-only. */
export async function GET(request: NextRequest) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  return toResponse(await getLeadFunnelForTenant(auth.tenant));
}
