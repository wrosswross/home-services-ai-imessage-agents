import type { NextRequest } from "next/server";

import { upsertQuoteForTenant } from "@/records/lib/internal-comms/quotes";
import { authorizeInternalRequest, readJsonBody, runIdempotent } from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

/** Make a quote, or fix the draft just made for this customer. Never sends it. */
export async function POST(request: NextRequest) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  const body = await readJsonBody(request);
  return runIdempotent(request, { tenant: auth.tenant, scope: "quotes.upsert", required: true }, () =>
    upsertQuoteForTenant(auth.tenant, body),
  );
}
