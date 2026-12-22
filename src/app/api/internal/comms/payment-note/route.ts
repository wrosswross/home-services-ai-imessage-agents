import type { NextRequest } from "next/server";

import { getPaymentNoteForTenant, setPaymentNoteForTenant } from "@/records/lib/internal-comms/payment-note";
import {
  authorizeInternalRequest,
  readJsonBody,
  runIdempotent,
  toResponse,
} from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

/** The owner's off-Village payment note and whether card payments are ready. */
export async function GET(request: NextRequest) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  return toResponse(await getPaymentNoteForTenant(auth.tenant));
}

/** Save the note the owner gave Vinny. Never messages anyone. */
export async function PUT(request: NextRequest) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  const body = await readJsonBody(request);
  return runIdempotent(request, { tenant: auth.tenant, scope: "payment_note.set" }, () =>
    setPaymentNoteForTenant(auth.tenant, body),
  );
}
