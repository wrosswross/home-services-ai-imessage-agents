// Keeps the agents aware of what the owner did outside the conversation. A
// quote created in the app is written to the customer's memory and to the
// conversation event history, so the next turn knows about it.

import { inngest } from "@/inngest/client";
import { normalizeEmail } from "@/lib/identity/normalize";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { getCustomerReachability } from "@/lib/memory/reachability";

export const syncDashboardQuote = inngest.createFunction(
  { id: "sync-dashboard-quote", retries: 1 },
  { event: "comms/quote.created" },
  async ({ event, step }) => {
    const { tenantId, customerUserId, customerEmail, quoteId } = event.data;

    if (!customerUserId) return { skipped: "no_customer_user_id" };

    // 1. Resolve or create the customer actor
    const customerActor = await step.run("resolve-actor", async () => {
      const actor = await prisma.actor.findFirst({
        where: { linkedUserId: customerUserId },
        select: { id: true, phoneE164: true, email: true },
      });

      if (actor) return actor;

      // Dashboard-created customers may not have interacted with Village yet
      if (customerEmail) {
        const newActor = await prisma.actor.create({
          data: {
            kind: "homeowner",
            email: normalizeEmail(customerEmail),
            linkedUserId: customerUserId,
          },
          select: { id: true, phoneE164: true, email: true },
        });
        return newActor;
      }

      return null;
    });

    if (!customerActor) {
      logger.warn("sync_dashboard.no_actor", { tenantId, customerUserId });
      return { skipped: "no_actor_resolvable" };
    }

    // 2. Write CustomerMemoryEntry (idempotent by quoteId)
    await step.run("write-memory", async () => {
      const existing = await prisma.customerMemoryEntry.findFirst({
        where: {
          tenantId,
          customerActorId: customerActor.id,
          source: "dashboard",
          content: { contains: quoteId },
        },
        select: { id: true },
      });

      if (existing) return;

      await prisma.customerMemoryEntry.create({
        data: {
          tenantId,
          customerActorId: customerActor.id,
          source: "dashboard",
          category: "history",
          content: `Quote created via dashboard (ID: ${quoteId})`,
        },
      });
    });

    // 3. Write ConversationEvent if a conversation exists
    const conversationId = await step.run("find-conversation", async () => {
      const conv = await prisma.conversation.findFirst({
        where: {
          tenantId,
          mode: "homeowner_dm",
          participants: {
            some: { actorId: customerActor.id, removedAt: null },
          },
        },
        select: { id: true },
        orderBy: { lastInboundAt: "desc" },
      });
      return conv?.id ?? null;
    });

    if (conversationId) {
      await step.run("write-event", async () => {
        await prisma.conversationEvent.create({
          data: {
            tenantId,
            conversationId,
            customerActorId: customerActor.id,
            kind: "dashboard_action",
            summary: "Quote created via dashboard",
            metadata: { quoteId, source: "dashboard" },
          },
        });
      });
    }

    // 4. Check customer reachability
    const reach = await step.run("check-reachability", async () => {
      return getCustomerReachability(tenantId, customerActor.id);
    });

    if (reach.channels.length === 0) {
      logger.info("sync_dashboard.unreachable", {
        tenantId,
        customerActorId: customerActor.id,
      });
      return { synced: false, reason: "customer_unreachable" };
    }

    // Delivery is handled by existing proactive workflows (e.g. quote-follow-up)
    // , this function only handles the memory + event layer.
    logger.info("sync_dashboard.complete", {
      tenantId,
      customerActorId: customerActor.id,
      channels: reach.channels,
    });

    return { synced: true, channels: reach.channels };
  },
);
