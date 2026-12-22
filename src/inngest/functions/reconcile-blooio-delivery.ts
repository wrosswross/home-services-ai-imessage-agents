// Durable worker for Blooio delivery-status + safety webhooks.

import { inngest } from "@/lib/inngest";
import {
  reconcileBlooioStatus,
  type BlooioDeliveryEventName,
} from "@/lib/delivery/reconcile-blooio-status";
import { sendOutboundEmail } from "@/lib/channels/agentmail/outbound";
import { INTERNAL_REVIEW_EMAIL, VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { logger } from "@/lib/logger";

const DELIVERY_EVENTS = new Set<string>([
  "message.queued",
  "message.sent",
  "message.delivered",
  "message.failed",
  "message.read",
]);

export const reconcileBlooioDelivery = inngest.createFunction(
  { id: "reconcile-blooio-delivery", retries: 3 },
  { event: "comms/blooio.delivery_status" },
  async ({ event, step }) => {
    const data = event.data as {
      event: string;
      messageId: string;
      failureReason?: string | null;
      occurredAt?: string | null;
    };

    if (!DELIVERY_EVENTS.has(data.event)) {
      return { skipped: true, reason: "not_delivery_event" };
    }

    return step.run("reconcile-ledger", () =>
      reconcileBlooioStatus({
        event: data.event as BlooioDeliveryEventName,
        messageId: data.messageId,
        failureReason: data.failureReason ?? null,
        occurredAt: data.occurredAt ? new Date(data.occurredAt) : null,
      }),
    );
  },
);

export const handleBlooioSafetyEvent = inngest.createFunction(
  { id: "handle-blooio-safety-event", retries: 2 },
  { event: "comms/blooio.safety" },
  async ({ event, step }) => {
    const data = event.data as {
      event: string;
      phoneNumber?: string | null;
      channelId?: string | null;
      tier?: string | null;
      action?: string | null;
      previousAction?: string | null;
      allocationType?: string | null;
      reasons?: unknown;
      bannedAt?: string | null;
    };

    logger.error("blooio.safety_event", {
      event: data.event,
      phoneNumber: data.phoneNumber ?? null,
      channelId: data.channelId ?? null,
      tier: data.tier ?? null,
      action: data.action ?? null,
      previousAction: data.previousAction ?? null,
      allocationType: data.allocationType ?? null,
      reasons: data.reasons ?? null,
      bannedAt: data.bannedAt ?? null,
    });

    const isBan = data.event === "safety.number_banned";
    const subject = isBan
      ? `URGENT: Blooio number banned (${data.phoneNumber ?? data.channelId ?? "unknown"})`
      : `Blooio safety state changed (${data.action ?? data.tier ?? "update"})`;

    const bodyText = [
      "Blooio safety webhook for the Village shared messaging number.",
      "",
      `Event: ${data.event}`,
      `Phone: ${data.phoneNumber ?? "(none)"}`,
      `Channel: ${data.channelId ?? "(none)"}`,
      `Allocation: ${data.allocationType ?? "(n/a)"}`,
      `Tier: ${data.tier ?? "(n/a)"}`,
      `Action: ${data.action ?? "(n/a)"} (was ${data.previousAction ?? "n/a"})`,
      `Banned at: ${data.bannedAt ?? "(n/a)"}`,
      `Reasons: ${JSON.stringify(data.reasons ?? null)}`,
      "",
      isBan
        ? "A ban on the shared number affects every tenant. Investigate immediately."
        : "Review warm-up / sending pattern before the shared number escalates further.",
    ].join("\n");

    await step.run("page-internal-review", () =>
      sendOutboundEmail({
        tenantId: VILLAGE_HOUSE_TENANT_ID,
        toEmail: INTERNAL_REVIEW_EMAIL,
        subject,
        bodyText,
        bodyHtml: `<pre>${bodyText.replace(/</g, "&lt;")}</pre>`,
        trigger: "internal_review",
        signatureName: "Village",
      }),
    );

    return { paged: true, event: data.event };
  },
);
