import type { NextRequest } from "next/server";
import { z } from "zod";

import { patchQuoteForTenant } from "@/records/lib/internal-comms/quotes";
import {
  authorizeInternalRequest,
  contractError,
  readJsonBody,
  runIdempotent,
  toResponse,
} from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

/** Fix an open quote in place: same number and link, nothing re-sent. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return toResponse(contractError("invalid", "id must be a UUID", 400));
  }
  const body = await readJsonBody(request);
  return runIdempotent(request, { tenant: auth.tenant, scope: "quotes.update", required: true }, () =>
    patchQuoteForTenant(auth.tenant, id, body),
  );
}
