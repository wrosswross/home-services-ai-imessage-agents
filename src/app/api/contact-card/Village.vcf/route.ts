import { type NextRequest, NextResponse } from "next/server";

import { VILLAGE_CONTACT_PHOTO_JPEG_BASE64 } from "@/lib/contact-card/village-photo";
import { tryNormalizePhone } from "@/lib/identity/normalize";

export const dynamic = "force-dynamic";

/** vCard lines longer than 75 octets fold onto continuation lines that start with a space. */
function fold(line: string): string {
  const parts: string[] = [];
  for (let i = 0; i < line.length; i += 74) parts.push(line.slice(i, i + 74));
  return parts.join("\r\n ");
}

/** Serve the Village vCard attached to provider onboarding texts. */
export function GET(request: NextRequest): NextResponse {
  const phone = tryNormalizePhone(
    request.nextUrl.searchParams.get("phone") ?? "",
  );
  if (!phone) {
    return NextResponse.json(
      { error: "Valid phone is required" },
      { status: 400 },
    );
  }

  const vcard = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    "N:;Village;;;",
    "FN:Village",
    "ORG:Village",
    `TEL;TYPE=CELL:${phone}`,
    "URL:https://village.example.com",
    // Without a photo, saved contacts and iMessage show a gray placeholder.
    fold(`PHOTO;ENCODING=b;TYPE=JPEG:${VILLAGE_CONTACT_PHOTO_JPEG_BASE64}`),
    "END:VCARD",
    "",
  ].join("\r\n");

  return new NextResponse(vcard, {
    headers: {
      "Cache-Control": "public, max-age=86400",
      "Content-Disposition": 'attachment; filename="Village.vcf"',
      "Content-Type": "text/vcard; charset=utf-8",
    },
  });
}
