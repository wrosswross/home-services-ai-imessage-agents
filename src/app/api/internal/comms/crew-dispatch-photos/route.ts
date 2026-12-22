// Comms → Village crew dispatch photo upload. The messaging side must not hold
// SUPABASE_SERVICE_ROLE_KEY; it signs with COMMS_INTERNAL_SECRET and Village
// writes into the private `chat-media` bucket + public.crew_dispatch_photos.

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  INTERNAL_SIGNATURE_HEADER,
  INTERNAL_TENANT_HEADER,
  INTERNAL_TIMESTAMP_HEADER,
  verifyInternalSignature,
} from "@/records/lib/comms/internal-signature";
import { uploadCrewDispatchPhotoFromBase64 } from "@/records/lib/crew/dispatch-photos";

export const runtime = "nodejs";

const bodySchema = z.object({
  dispatchId: z.string().uuid(),
  fileName: z.string().min(1).max(120),
  mimeType: z.string().min(3).max(100),
  base64: z.string().min(1).max(12_000_000),
  caption: z.string().max(200).nullable().optional(),
});

function getInternalSecret(): string | null {
  const secret = process.env.COMMS_INTERNAL_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : null;
}

export async function POST(request: NextRequest) {
  const secret = getInternalSecret();
  if (!secret) {
    return NextResponse.json(
      { error: "Internal crew dispatch photo upload is not configured" },
      { status: 503 },
    );
  }

  const tenantId = request.headers.get(INTERNAL_TENANT_HEADER);
  const ok = verifyInternalSignature({
    secret,
    timestamp: request.headers.get(INTERNAL_TIMESTAMP_HEADER),
    signature: request.headers.get(INTERNAL_SIGNATURE_HEADER),
    tenantId,
  });
  if (!ok || !tenantId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const { dispatchId, fileName, mimeType, base64, caption } = parsed.data;
  const result = await uploadCrewDispatchPhotoFromBase64({
    dispatchId,
    providerProfileId: tenantId,
    fileName,
    mimeType,
    base64,
    caption: caption ?? null,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json(
    { id: result.photo.id, fileUrl: result.photo.fileUrl, sortOrder: result.photo.sortOrder },
    { status: 201 },
  );
}
