import { prisma } from "@/records/lib/prisma";
import { createNotification } from "@/records/lib/notifications";
import { trackServerEvent } from "@/records/lib/posthog/track";
import { CommsNotConfiguredError, signedCommsFetch } from "@/records/lib/comms/server";
import { attachBookingToQuote } from "@/records/lib/quotes/attach-booking-quote";
import { isCompleteQuoteAddress, QUOTE_SEND_ADDRESS_ERROR } from "@/records/lib/quotes/quote-address";
import {
  commsDocumentSendBody,
  type parseDocumentSendForwardFields,
} from "@/records/lib/builders/document-sms";
import { CAP_REACHED_MESSAGE, claimDocumentUsageOnSend } from "@/records/lib/billing/document-usage";
import { getProviderPlanAccess } from "@/records/lib/tier/provider-access";
import { routeResult, type RouteResult } from "@/records/lib/server/route-result";

export type DocumentSendFields = ReturnType<typeof parseDocumentSendForwardFields>;

// Sends a quote to the customer. Message DELIVERY (SMS card + email) and the
// draft -> sent flip are delegated to the messaging side so the send is recorded in
// the comms-backed Inbox (comms.conversation_events + follow-up Inngest events)
// and customer replies thread. Village keeps the business logic: draft
// validation, the customer in-app notification, and the activation analytics
// event. Shared by POST /api/quotes/[id]/send and the MCP send tools.
export async function sendQuoteForUser(
  userId: string,
  quoteId: string,
  forwarded: DocumentSendFields,
): Promise<RouteResult> {
  const provider = await prisma.providerProfile.findUnique({
    where: { userId },
    include: { user: { select: { firstName: true } } },
  });
  if (!provider) return routeResult({ error: "Provider not found" }, 404);

  const quote = await prisma.quote.findFirst({
    where: { id: quoteId, providerProfileId: provider.id },
  });
  if (!quote) return routeResult({ error: "Quote not found" }, 404);

  const bookingId = forwarded.bookingId ?? null;
  const firstSend = quote.status === "draft";
  if (firstSend && !isCompleteQuoteAddress(quote)) {
    return routeResult({ error: QUOTE_SEND_ADDRESS_ERROR }, 400);
  }
  if (firstSend) {
    const usage = await claimDocumentUsageOnSend({
      kind: "quote",
      providerProfileId: provider.id,
      access: await getProviderPlanAccess(userId),
      document: quote,
    });
    if (!usage.ok) {
      return routeResult({ error: CAP_REACHED_MESSAGE.quote, upgrade: usage.upgrade }, 403);
    }
  }

  // Delegate delivery + status flip to comms. Channel-scoped retry on an
  // already-sent quote uses the same endpoint. Village side effects run once.
  let commsResponse: Response;
  try {
    commsResponse = await signedCommsFetch(
      provider.id,
      `/api/inbox/quotes/${encodeURIComponent(quoteId)}/send`,
      {
        method: "POST",
        body: JSON.stringify(
          commsDocumentSendBody({
            conversationId: forwarded.conversationId,
            smsBody: forwarded.smsBody,
            channels: forwarded.channels,
          }),
        ),
      },
    );
  } catch (err) {
    if (err instanceof CommsNotConfiguredError) {
      return routeResult({ error: err.message }, 503);
    }
    return routeResult({ error: "Messaging service is unavailable" }, 502);
  }
  const commsPayload = (await commsResponse.json().catch(() => ({}))) as Record<string, unknown>;
  if (!commsResponse.ok) {
    const upstream = commsPayload as { error?: string };
    return routeResult(
      { error: upstream.error?.trim() || "Could not send quote" },
      commsResponse.status >= 400 ? commsResponse.status : 502,
    );
  }

  if (firstSend) {
    await trackServerEvent({
      distinctId: userId,
      event: "quote_sent",
      providerProfileId: provider.id,
      properties: {
        quote_id: quote.id,
        total_cents: quote.totalCents,
        has_customer_profile: Boolean(quote.customerProfileId),
      },
    });

    if (bookingId) {
      await attachBookingToQuote({
        bookingId,
        quoteId: quote.id,
        providerProfileId: provider.id,
        quotedAmountCents: quote.totalCents,
      });
    }

    if (quote.customerProfileId) {
      const customerProfile = await prisma.customerProfile.findUnique({
        where: { id: quote.customerProfileId },
      });
      if (customerProfile) {
        await createNotification({
          userId: customerProfile.userId,
          type: "quote_received",
          title: "New Quote Received",
          body: `${provider.user.firstName} sent you a quote for ${(quote.totalCents / 100).toFixed(2)}.`,
          data: { quote_id: quote.id, token: quote.token },
        });
      }
    }
  }

  return routeResult({
    publicUrl: `/quotes/${quote.token}`,
    token: quote.token,
    ...(commsPayload.delivery ? { delivery: commsPayload.delivery } : {}),
    ...(commsPayload.deliveries ? { deliveries: commsPayload.deliveries } : {}),
    ...("receipt" in commsPayload ? { receipt: commsPayload.receipt } : {}),
  });
}
