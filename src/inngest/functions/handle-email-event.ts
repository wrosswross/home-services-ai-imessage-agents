// Bounces and spam complaints from AgentMail. Either one suppresses the
// address for that tenant, so Village stops emailing someone it cannot reach
// or who asked not to hear from it.

import { inngest } from "@/lib/inngest";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

// AgentMail webhook payload shapes (from Webhook Events docs):
// message.bounced  → { event_type, bounce: { inbox_id, thread_id, message_id, type, sub_type, recipients: [{ address, status }] } }
// message.complained → { event_type, complaint: { inbox_id, thread_id, message_id, type, sub_type, recipients: ["addr"] } }
type BouncePayload = {
  bounce: {
    inbox_id: string;
    recipients: Array<{ address: string; status: string }>;
  };
};

type ComplaintPayload = {
  complaint: {
    inbox_id: string;
    recipients: string[];
  };
};

export const handleEmailEvent = inngest.createFunction(
  {
    id: "handle-email-event",
    retries: 3,
  },
  { event: "comms/email.delivery_event" },
  async ({ event, step }) => {
    const { eventType, payload } = event.data;

    if (eventType === "message.bounced") {
      await step.run("process-bounce", async () => {
        const detail = payload as BouncePayload;
        const { bounce } = detail;

        const endpoint = await prisma.channelEndpoint.findFirst({
          where: { externalId: bounce.inbox_id, channel: "email", active: true },
          select: { tenantId: true },
        });

        if (!endpoint) {
          logger.info("email_event.bounce_no_endpoint", { inboxId: bounce.inbox_id });
          return;
        }

        for (const recipient of bounce.recipients) {
          await prisma.suppression.upsert({
            where: {
              tenantId_channel_address: {
                tenantId: endpoint.tenantId,
                channel: "email",
                address: recipient.address,
              },
            },
            create: {
              tenantId: endpoint.tenantId,
              channel: "email",
              address: recipient.address,
              reason: "bounced",
            },
            update: {},
          });

          logger.info("email_event.bounce_suppressed", {
            tenantId: endpoint.tenantId,
            address: recipient.address,
            status: recipient.status,
          });
        }
      });

      return { processed: "bounced" };
    }

    if (eventType === "message.complained") {
      await step.run("process-complaint", async () => {
        const detail = payload as ComplaintPayload;
        const { complaint } = detail;

        const endpoint = await prisma.channelEndpoint.findFirst({
          where: { externalId: complaint.inbox_id, channel: "email", active: true },
          select: { tenantId: true },
        });

        if (!endpoint) {
          logger.info("email_event.complaint_no_endpoint", { inboxId: complaint.inbox_id });
          return;
        }

        for (const address of complaint.recipients) {
          await prisma.suppression.upsert({
            where: {
              tenantId_channel_address: {
                tenantId: endpoint.tenantId,
                channel: "email",
                address,
              },
            },
            create: {
              tenantId: endpoint.tenantId,
              channel: "email",
              address,
              reason: "complained",
            },
            update: {},
          });

          logger.info("email_event.complaint_suppressed", {
            tenantId: endpoint.tenantId,
            address,
          });
        }
      });

      return { processed: "complained" };
    }

    logger.info("email_event.unhandled_type", { eventType });
    return { skipped: eventType };
  },
);
