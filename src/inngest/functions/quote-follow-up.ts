// Follow-up emails for a quote the customer has not answered, at 3, 7 and 14
// days by default. Each one checks the quote is still open before it sends.

import { inngest } from "@/inngest/client";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { sendOutboundEmail } from "@/lib/channels/agentmail/outbound";
import { Prisma } from "@prisma/client";
import { loadAndResolveSend } from "@/lib/messaging/gate-customer-send";

export const quoteFollowUp = inngest.createFunction(
  { id: "quote-follow-up", retries: 2 },
  { event: "comms/quote.created" },
  async ({ event, step }) => {
    const { quoteId, customerEmail, tenantId } = event.data;

    if (!customerEmail) return { skipped: "no_customer_email" };

    const prefs = await step.run("load-prefs", async () => {
      const p = await prisma.providerPreferences.findUnique({
        where: { tenantId },
        select: { channelPolicy: true, proactiveEnabled: true },
      });
      return p;
    });

    const decision = await loadAndResolveSend({
      tenantId,
      messageType: "quoteFollowUps",
      customer: { email: customerEmail },
    });
    // Defer at enqueue time must not cancel the multi-day campaign. Quiet
    // hours are honoured later inside sendOutboundEmail.
    if (decision.outcome === "block") {
      return { skipped: decision.reason };
    }

    const emailPolicy = (prefs?.channelPolicy as Record<string, unknown>)
      ?.email as Record<string, unknown> | undefined;
    const followUpDays = (emailPolicy?.quoteFollowUpDays as
      number[] | undefined) ?? [3, 7, 14];

    for (let i = 0; i < followUpDays.length; i++) {
      const dayLabel = followUpDays[i]!;

      // Sleep the delta between steps, not the absolute day count
      const sleepDays = i === 0 ? dayLabel : dayLabel - followUpDays[i - 1]!;
      await step.sleep(`wait-${dayLabel}d`, `${sleepDays}d`);

      const shouldSend = await step.run(`check-day-${dayLabel}`, async () => {
        // Only send if the quote is still awaiting a response
        const quote = await prisma.$queryRaw<Array<{ status: string }>>(
          Prisma.sql`
            SELECT status
            FROM public.quotes
            WHERE id = ${quoteId}::uuid
              AND provider_profile_id = ${tenantId}::uuid
            LIMIT 1
          `,
        );
        if (!quote[0]) return false;
        return quote[0].status === "sent" || quote[0].status === "viewed";
      });

      if (!shouldSend) {
        logger.info("quote_follow_up.cancelled", { quoteId, atDay: dayLabel });
        return { cancelled: "quote_responded", atDay: dayLabel };
      }

      const isFirst = i === 0;
      const isLast = i === followUpDays.length - 1;

      let subject: string;
      let body: string;

      if (isFirst) {
        subject = "Following up on your quote";
        body =
          "Hi, just wanted to follow up on the quote we sent over. " +
          "If you have any questions or would like to discuss the details, " +
          "feel free to reply to this email. We're happy to help.";
      } else if (isLast) {
        subject = "Your quote is expiring soon";
        body =
          "We wanted to reach out one more time about the quote we sent. " +
          "It will be expiring soon. If you're still interested or would like to make any changes, " +
          "please let us know. We'd love to work with you.";
      } else {
        subject = "Checking in on your quote";
        body =
          "Hi, we're following up on the quote we sent. " +
          "We haven't heard back yet and wanted to make sure you received it. " +
          "Let us know if you'd like to move forward or if you have any questions.";
      }

      await step.run(`send-day-${dayLabel}`, async () => {
        return sendOutboundEmail({
          tenantId,
          toEmail: customerEmail,
          subject,
          bodyText: body,
          trigger: "quote_follow_up",
          messageType: "quoteFollowUps",
          ccProviderEmail: true,
        });
      });
    }

    return { completed: true, followUpsSent: followUpDays.length };
  },
);
