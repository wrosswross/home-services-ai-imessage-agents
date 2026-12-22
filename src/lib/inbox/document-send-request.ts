// Shared POST body for canonical quote/invoice send. Additive and optional.

import { z } from "zod";

import { DOCUMENT_SMS_MAX_LENGTH } from "@/lib/inbox/document-sms-body";

export const DocumentSendChannelSchema = z.enum(["sms", "email"]);
export type DocumentSendChannel = z.infer<typeof DocumentSendChannelSchema>;

export const DocumentSendRequestSchema = z.object({
  conversationId: z.string().uuid().nullable().optional(),
  // Trim before min/max so whitespace-only bodies are rejected, not logged.
  smsBody: z.string().trim().min(1).max(DOCUMENT_SMS_MAX_LENGTH).optional(),
  channels: z
    .array(DocumentSendChannelSchema)
    .min(1)
    .max(2)
    .refine((value) => new Set(value).size === value.length, {
      message: "channels must be unique",
    })
    .optional(),
  // Village owns public.invoices.request_review_on_paid. Accept so the
  // inbox send proxy does not drop the field before Village persists it.
  requestReviewOnPaid: z.boolean().optional(),
  /**
   * The owner pressed Send (dashboard) or approved it (Claude
   * connector). Their delivery toggles cover automated messages only.
   */
  ownerRequested: z.boolean().optional(),
});
export type DocumentSendRequest = z.infer<typeof DocumentSendRequestSchema>;

export function selectedDocumentChannels(
  channels: DocumentSendChannel[] | undefined,
): { sms: boolean; email: boolean } {
  if (!channels || channels.length === 0) {
    return { sms: true, email: true };
  }
  return {
    sms: channels.includes("sms"),
    email: channels.includes("email"),
  };
}
