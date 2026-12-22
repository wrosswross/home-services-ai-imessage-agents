// Comms -> Village logo upload. When an owner texts Vinny a photo and says it
// is their logo, the messaging side (no service-role key) sends the bytes here,
// signed with COMMS_INTERNAL_SECRET over the whole body, and Village stores
// it in the private `profile-photos` bucket like the app's own uploader.

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { setLogoFromBytes } from "@/records/lib/booking-page/logo";
import { readVerifiedInternalBody } from "@/records/lib/jobs/internal-request";

export const runtime = "nodejs";

const bodySchema = z.object({
  providerProfileId: z.string().uuid(),
  // ~10 MB of image as base64; the lib re-checks the decoded size.
  base64: z.string().min(1).max(14_000_000),
  fileName: z.string().max(120).nullable().optional(),
  replace: z.boolean(),
});

export async function POST(request: NextRequest) {
  const verified = await readVerifiedInternalBody(request);
  if (!verified.ok) return verified.response;

  let json: unknown;
  try {
    json = verified.rawBody ? JSON.parse(verified.rawBody) : null;
  } catch {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  const { providerProfileId, base64, fileName, replace } = parsed.data;
  const result = await setLogoFromBytes({
    providerProfileId,
    bytes: new Uint8Array(Buffer.from(base64, "base64")),
    fileName: fileName ?? null,
    replace,
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(result);
}
