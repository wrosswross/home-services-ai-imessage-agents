import type { NextRequest } from "next/server";
import { z } from "zod";

import { repairJobVisibilityForTenant } from "@/records/lib/internal-comms/jobs";
import {
  authorizeInternalRequest,
  contractError,
  runIdempotent,
  toResponse,
} from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

/**
 * A live job with no job day never reaches the calendar. Add
 * the first day from the booking's own time. Safe to repeat.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ bookingId: string }> },
) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  const { bookingId } = await params;
  if (!z.string().uuid().safeParse(bookingId).success) {
    return toResponse(contractError("invalid", "bookingId must be a UUID", 400));
  }
  return runIdempotent(
    request,
    { tenant: auth.tenant, scope: "jobs.repair", required: false },
    () => repairJobVisibilityForTenant(auth.tenant, bookingId),
  );
}
