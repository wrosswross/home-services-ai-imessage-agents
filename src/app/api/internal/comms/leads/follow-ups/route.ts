import type { NextRequest } from "next/server";

import { listFollowUpLeadsForTenant } from "@/records/lib/internal-comms/leads";
import { authorizeInternalRequest, toResponse } from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

/** Open quoted leads whose quote went out 3 to 40 days ago, for the text nudges. Read-only. */
export async function GET(request: NextRequest) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  return toResponse(await listFollowUpLeadsForTenant(auth.tenant));
}
