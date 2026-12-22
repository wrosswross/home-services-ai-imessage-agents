import type { NextRequest } from "next/server";

import { fixMetaFormForTenant } from "@/records/lib/internal-comms/meta-forms";
import { authorizeInternalRequest, readJsonBody, runIdempotent } from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

/** Fix one question or answer match on a lead form, from chat. Never messages anyone. */
export async function POST(request: NextRequest) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  const body = await readJsonBody(request);
  return runIdempotent(
    request,
    { tenant: auth.tenant, scope: "meta.form_fix", required: true },
    () => fixMetaFormForTenant(auth.tenant, body),
  );
}
