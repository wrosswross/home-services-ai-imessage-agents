import { agentmailFetchAttachment } from "@/lib/channels/agentmail/client";

const AGENTMAIL_SCHEME = "agentmail://";

export async function resolveAttachmentUrl(storageUrl: string): Promise<string> {
  if (!storageUrl.startsWith(AGENTMAIL_SCHEME)) {
    return storageUrl;
  }

  // agentmail://inboxId/messageId/attachmentId
  const path = storageUrl.slice(AGENTMAIL_SCHEME.length);
  const segments = path.split("/");

  if (segments.length !== 3 || segments.some((s) => !s)) {
    throw new Error(
      `Malformed agentmail URI: expected agentmail://<inboxId>/<messageId>/<attachmentId>, got "${storageUrl}"`,
    );
  }

  const [inboxId, messageId, attachmentId] = segments as [string, string, string];
  const { downloadUrl } = await agentmailFetchAttachment(inboxId, messageId, attachmentId);
  return downloadUrl;
}
