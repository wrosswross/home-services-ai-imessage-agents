import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/records/lib/api/errors";
import {
  verifyVillageBodyHmac,
  VILLAGE_SIGNATURE_HEADER,
  VILLAGE_TIMESTAMP_HEADER,
} from "@/records/lib/jobs/internal-hmac";
import { getVillageCommsSharedSecret } from "@/records/lib/jobs/internal-secret";

export async function readVerifiedInternalBody(
  request: NextRequest,
): Promise<{ ok: true; rawBody: string } | { ok: false; response: NextResponse }> {
  const secret = getVillageCommsSharedSecret();
  if (!secret) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Internal API is not configured" }, { status: 503 }),
    };
  }

  const rawBody = await request.text();
  const valid = verifyVillageBodyHmac({
    secret,
    timestamp: request.headers.get(VILLAGE_TIMESTAMP_HEADER),
    signature: request.headers.get(VILLAGE_SIGNATURE_HEADER),
    rawBody,
  });
  if (!valid) {
    return {
      ok: false,
      response: apiError("Unauthorized", "ApiErrors.auth.unauthorized", { status: 401 }),
    };
  }
  return { ok: true, rawBody };
}
