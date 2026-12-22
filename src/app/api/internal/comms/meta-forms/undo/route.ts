import type { NextRequest } from "next/server";

import { undoMetaFormFixForTenant } from "@/records/lib/internal-comms/meta-forms";
import { authorizeInternalRequest, readJsonBody, runIdempotent } from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

/** Undo one form fix from chat (the card's Undo). Never messages anyone. */
export async function POST(request: NextRequest) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  const body = await readJsonBody(request);
  return runIdempotent(
    request,
    { tenant: auth.tenant, scope: "meta.form_fix_undo", required: true },
    () => undoMetaFormFixForTenant(auth.tenant, body),
  );
}
