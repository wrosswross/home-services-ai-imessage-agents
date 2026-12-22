import type { NextRequest } from "next/server";
import { z } from "zod";

import { withdrawQuoteForTenant } from "@/records/lib/internal-comms/quotes";
import {
  authorizeInternalRequest,
  contractError,
  readJsonBody,
  runIdempotent,
  toResponse,
} from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

/** Take a quote back, with a reason. Its page says it was withdrawn. Never messages the customer. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return toResponse(contractError("invalid", "id must be a UUID", 400));
  }
  const body = await readJsonBody(request);
  return runIdempotent(request, { tenant: auth.tenant, scope: "quotes.withdraw", required: true }, () =>
    withdrawQuoteForTenant(auth.tenant, id, body),
  );
}
