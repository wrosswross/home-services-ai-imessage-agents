import type { NextRequest } from "next/server";

import { authorizeInternalRequest, toResponse } from "@/records/lib/internal-comms/route";
import { getRevenueSummaryForTenant } from "@/records/lib/internal-comms/revenue-summary";

export const runtime = "nodejs";

/** Revenue this month so far vs the same span last month, 8 weekly totals, owed, jobs done. Read-only. */
export async function GET(request: NextRequest) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  return toResponse(await getRevenueSummaryForTenant(auth.tenant));
}
