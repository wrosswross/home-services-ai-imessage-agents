import type { NextRequest } from "next/server";

import { findLeadsForTenant } from "@/records/lib/internal-comms/leads";
import { authorizeInternalRequest, toResponse } from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

/** A person's leads with where each stands, for Vinny in chat. Read-only. */
export async function GET(request: NextRequest) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  return toResponse(await findLeadsForTenant(auth.tenant, request.nextUrl.searchParams));
}
