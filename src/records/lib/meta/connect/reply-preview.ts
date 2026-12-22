import "server-only";

import { signedCommsFetch } from "@/records/lib/comms/server";

export const FIRST_REPLY_PREVIEW_COMMS_PATH = "/api/inbox/first-reply-preview";

/**
 * Vinny's first reply as a real lead from this form would get it, for the
 * test lead result. The messaging side renders it with the same composer
 * the send path uses, so the preview never drifts from what goes out. Only
 * customer-safe service names go in (never the form name). Null on any
 * failure: the result just shows no preview.
 */
export async function fetchFirstReplyPreview(args: {
  providerProfileId: string;
  services: string[];
  addressLine1: string | null;
}): Promise<string[] | null> {
  try {
    const response = await signedCommsFetch(
      args.providerProfileId,
      FIRST_REPLY_PREVIEW_COMMS_PATH,
      {
        method: "POST",
        body: JSON.stringify({
          services: args.services.slice(0, 12),
          ...(args.addressLine1 ? { addressLine1: args.addressLine1.slice(0, 200) } : {}),
        }),
      },
    );
    if (!response.ok) return null;
    const data = (await response.json().catch(() => null)) as { texts?: unknown } | null;
    const texts = Array.isArray(data?.texts)
      ? data.texts.filter((t): t is string => typeof t === "string" && t.trim() !== "")
      : [];
    return texts.length > 0 ? texts.slice(0, 3) : null;
  } catch {
    return null;
  }
}
