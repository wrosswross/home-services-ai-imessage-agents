import type { NextRequest } from "next/server";

import { listMetaFormsForTenant } from "@/records/lib/internal-comms/meta-forms";
import { authorizeInternalRequest, toResponse } from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

/** The business's lead forms with Vinny's matches, for the fix in chat. Read-only. */
export async function GET(request: NextRequest) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  return toResponse(await listMetaFormsForTenant(auth.tenant));
}
