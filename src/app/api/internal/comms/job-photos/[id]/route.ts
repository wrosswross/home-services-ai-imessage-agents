import type { NextRequest } from "next/server";
import { z } from "zod";

import { removeJobPhotos } from "@/records/lib/booking-page/job-photos";
import {
  authorizeInternalRequest,
  contractError,
  contractResult,
  runIdempotent,
  toResponse,
} from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

/** Take a before/after card off the booking page (hidden, so it can come back). */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return toResponse(contractError("invalid", "id must be a UUID", 400));
  }
  return runIdempotent(request, { tenant: auth.tenant, scope: "job_photos.remove", required: true }, async () => {
    const result = await removeJobPhotos(auth.tenant.providerProfileId, id);
    if (!result.ok) return contractError("not_found", "Those photos weren't found", 404);
    return contractResult({ removed: result.removed, projectId: id, name: result.name });
  });
}
