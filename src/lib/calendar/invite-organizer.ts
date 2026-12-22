// Who a calendar invite says it's from (ORGANIZER), which is where RSVPs go.
//
// A provider with an AgentMail inbox organizes from that inbox. One without
// organizes from replies+{code}@, where the code is derived from the event UID:
// the invite, its updates and its cancellation all carry the same organizer,
// and Accept/Decline replies route back to this booking.

import { getProviderEmailInbox } from "@/lib/contact-links";
import { isResendConfigured } from "@/lib/channels/resend/client";
import {
  replyAddress,
  replyCodeForUid,
  saveReplyRoute,
} from "@/lib/email/reply-routes";

export type InviteOrganizer = {
  organizerEmail: string;
  /** Set when mail goes through Resend; pass it to sendOutboundEmail. */
  replyCode?: string;
};

export async function resolveInviteOrganizer(
  tenantId: string,
  event: {
    uid: string;
    bookingId?: string | null;
    conversationId?: string | null;
    customerEmail?: string | null;
  },
): Promise<InviteOrganizer | null> {
  const inbox = await getProviderEmailInbox(tenantId);
  if (inbox) return { organizerEmail: inbox };
  if (!isResendConfigured()) return null;

  const code = await saveReplyRoute({
    code: replyCodeForUid(event.uid),
    tenantId,
    kind: "calendar_invite",
    recipientEmail: event.customerEmail ?? null,
    conversationId: event.conversationId ?? null,
    bookingId: event.bookingId ?? null,
    icsUid: event.uid,
  });
  return { organizerEmail: replyAddress(code), replyCode: code };
}
