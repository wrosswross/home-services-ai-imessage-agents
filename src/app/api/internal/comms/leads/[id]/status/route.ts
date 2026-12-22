import type { NextRequest } from "next/server";
import { z } from "zod";

import { setLeadStatusForTenant } from "@/records/lib/internal-comms/leads";
import {
  authorizeInternalRequest,
  contractError,
  readJsonBody,
  runIdempotent,
  toResponse,
} from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

/** Set a lead's status from chat (close it, or set it back for Undo). Never messages anyone. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return toResponse(contractError("invalid", "id must be a UUID", 400));
  }
  const body = await readJsonBody(request);
  return runIdempotent(
    request,
    { tenant: auth.tenant, scope: "leads.status", required: true },
    () => setLeadStatusForTenant(auth.tenant, id, body),
  );
}
