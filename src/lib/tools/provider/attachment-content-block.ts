// Shared "attachment URL -> Anthropic vision content block" logic. Provider
// tools that need to hand an uploaded photo or PDF to Claude (receipt OCR,
// quote line-item extraction) all fetch the same way, so the fetch-and-classify
// step lives here once instead of being copy-pasted per tool.

import { resolveAttachmentUrl } from "@/lib/channels/agentmail/resolve-attachment";
import { resolveAttachmentMetadata } from "@/lib/channels/attachment-metadata";
import { logger } from "@/lib/logger";

type ImageMediaType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

export type AttachmentContentBlock =
  | { type: "image"; source: { type: "base64"; media_type: ImageMediaType; data: string } }
  | { type: "document"; source: { type: "base64"; media_type: "application/pdf"; data: string } };

function normalizeImageMediaType(mimeType: string): ImageMediaType {
  const mt = mimeType.toLowerCase();
  if (mt === "image/png") return "image/png";
  if (mt === "image/gif") return "image/gif";
  if (mt === "image/webp") return "image/webp";
  return "image/jpeg";
}

/**
 * Fetch an attachment URL and build the Anthropic content block for it: an
 * `image` block for photos, a `document` block for PDFs (Claude Sonnet 5.5
 * supports PDF understanding natively). Mime type comes from
 * `resolveAttachmentMetadata`'s HEAD request rather than trusting the caller,
 * since inbound markers don't always carry a reliable mime type.
 *
 * Returns null (and logs) on fetch failure or an unsupported mime type, so
 * callers can surface their own provider-facing error message.
 */
export async function fetchAttachmentContentBlock(
  attachmentUrl: string,
): Promise<AttachmentContentBlock | null> {
  try {
    const url = await resolveAttachmentUrl(attachmentUrl);
    const { mimeType } = await resolveAttachmentMetadata(url);

    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const buffer = await resp.arrayBuffer();
    const data = Buffer.from(buffer).toString("base64");

    if (mimeType === "application/pdf") {
      return { type: "document", source: { type: "base64", media_type: "application/pdf", data } };
    }
    if (mimeType.startsWith("image/")) {
      return {
        type: "image",
        source: { type: "base64", media_type: normalizeImageMediaType(mimeType), data },
      };
    }

    logger.warn("attachment_content_block.unsupported_mime_type", { url: attachmentUrl, mimeType });
    return null;
  } catch (err) {
    logger.warn("attachment_content_block.fetch_failed", { url: attachmentUrl, err: String(err) });
    return null;
  }
}
