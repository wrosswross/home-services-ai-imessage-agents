import { createHash } from "node:crypto";

import { VILLAGE_CONTACT_PHOTO_JPEG_BASE64 } from "@/lib/contact-card/village-photo";

// Bump when the vCard's text fields change, so the URL changes with them.
const CARD_FORMAT_REVISION = "2";

const CARD_VERSION = createHash("sha256")
  .update(`${CARD_FORMAT_REVISION}:${VILLAGE_CONTACT_PHOTO_JPEG_BASE64}`)
  .digest("hex")
  .slice(0, 12);

/**
 * Public URL of the Village vCard for one sending number.
 *
 * The `v` parameter changes whenever the card changes. Blooio downloads the
 * file by URL, and the URL was identical for every send, so a copy cached
 * before the logo was added could keep going out without a photo.
 */
export function villageContactCardUrl(appUrl: string, senderPhoneE164: string): string {
  const url = new URL("/api/contact-card/Village.vcf", appUrl);
  url.searchParams.set("phone", senderPhoneE164);
  url.searchParams.set("v", CARD_VERSION);
  return url.toString();
}
