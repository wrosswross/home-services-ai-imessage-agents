import { resolveAttachmentUrl } from "@/lib/channels/agentmail/resolve-attachment";
import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { getInboxAttachment } from "@/lib/inbox/queries";
import { InboxAttachmentResponseSchema } from "@/lib/inbox/types";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(req: Request, context: RouteContext) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const { id } = await context.params;
  const attachment = await getInboxAttachment(auth.tenantId, id);
  if (!attachment) {
    return Response.json({ error: "Attachment not found" }, { status: 404 });
  }

  const downloadUrl = await resolveAttachmentUrl(attachment.storageUrl);
  return Response.json(
    InboxAttachmentResponseSchema.parse({
      attachment: {
        id: attachment.id,
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        downloadUrl,
        messageId: attachment.messageId,
        conversationId: attachment.conversationId,
      },
    }),
  );
}

