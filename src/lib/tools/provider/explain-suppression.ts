import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import {
  loadAndResolveSend,
  parseEmailQueueMeta,
  parseSmsQueueMeta,
} from "@/lib/messaging/gate-customer-send";
import type {
  ResolveSendBlockReason,
  ResolveSendDeferReason,
  ResolveSendResult,
} from "@/lib/messaging/resolve-send";
import { prisma } from "@/lib/prisma";
import {
  CUSTOMER_COMMUNICATION_CATALOG,
  isCustomerCommunicationCatalogId,
  type CustomerCommunicationCatalogId,
} from "@/lib/provider/customer-communication-policy";
import * as providerData from "@/lib/provider/provider-data";
import type { CustomerRecord } from "@/lib/provider/provider-data";

const CATALOG_IDS = CUSTOMER_COMMUNICATION_CATALOG.map((entry) => entry.id) as [
  CustomerCommunicationCatalogId,
  ...CustomerCommunicationCatalogId[],
];

const DEFER_REASONS: readonly ResolveSendDeferReason[] = [
  "quiet_hours_deferred",
  "warmup_deferred",
];

function formatCustomerName(customer: CustomerRecord): string {
  return (
    [customer.firstName, customer.lastName].filter(Boolean).join(" ") ||
    "this customer"
  );
}

function customerIdForOverrides(customer: CustomerRecord): string | null {
  return customer.crmCustomerId ?? customer.customerProfileId ?? null;
}

function formatSendAt(sendAt: Date): string {
  return sendAt.toISOString();
}

function remedyForBlock(reason: ResolveSendBlockReason): string {
  switch (reason) {
    case "message_off":
      return "Turn this message on in Settings, or ask me to propose that change.";
    case "messaging_off":
      return "Turn proactive customer messaging on. Locked booking notices still send without it.";
    case "suppressed":
      return "They opted out or the address bounced. Email can be unblocked with manage_suppression. For texts they need to send START to Village.";
    case "no_channel":
      return "Add a phone number or email, or turn outbound email on if this message is email-only.";
    case "customer_override":
      return "This customer has this message turned off. Change the customer override in Settings if you want it to send.";
    case "job_override":
      return "This job has this message turned off. Change the job override if you want it to send.";
  }
}

function explainDecision(
  result: ResolveSendResult,
  label: string,
): string[] {
  if (result.outcome === "defer") {
    const until = formatSendAt(result.sendAt);
    const stillComing =
      result.reason === "quiet_hours_deferred"
        ? `Quiet hours deferred it. It is still coming at ${until}. No action needed.`
        : `Email warmup deferred it. It is still coming at ${until}. No action needed.`;
    return [
      "OUTCOME: deferred (not blocked)",
      `REASON: ${result.reason}`,
      `MESSAGE: ${label}`,
      `GATE: ${result.gate}`,
      `SETTING: ${result.setting}`,
      result.detail,
      stillComing,
    ];
  }

  if (result.outcome === "block") {
    return [
      "OUTCOME: blocked",
      `REASON: ${result.reason}`,
      `MESSAGE: ${label}`,
      `GATE: ${result.gate}`,
      `SETTING: ${result.setting}`,
      result.detail,
      `This will not send. ${remedyForBlock(result.reason)}`,
    ];
  }

  return [
    "OUTCOME: would_send",
    `REASON: ${result.reason}`,
    `MESSAGE: ${label}`,
    `CHANNELS: ${result.channels.join(" and ")}`,
    result.detail,
    "Current policy would send this now. If they did not receive it, look at delivery failure below, or it may not have been triggered yet.",
  ];
}

function catalogLabel(messageType: CustomerCommunicationCatalogId): string {
  return (
    CUSTOMER_COMMUNICATION_CATALOG.find((entry) => entry.id === messageType)
      ?.label ?? messageType
  );
}

export const explainSuppression = createTool({
  name: "explain_suppression",
  description:
    "Answer 'why didn't my customer get that?' with the real send-time reason. " +
    "Uses resolveSend decision reasons (blocked vs deferred) plus queued sends, " +
    "opt-out/bounce suppression, and delivery failures. " +
    "A deferred message is still coming and must never be described as blocked.",
  parameters: z
    .object({
      phone: z
        .string()
        .optional()
        .describe("Customer E.164 phone, e.g. +14045551234"),
      email: z.string().email().optional().describe("Customer email address"),
      name: z.string().optional().describe("Full or partial customer name"),
      messageType: z
        .enum(CATALOG_IDS)
        .optional()
        .describe("Catalog id such as statusUpdates, reviewRequests, quoteDelivery"),
      bookingId: z
        .string()
        .uuid()
        .optional()
        .describe("Booking UUID when the question is about a specific job"),
    })
    .refine((value) => Boolean(value.phone ?? value.email ?? value.name), {
      message: "Provide at least one of phone, email, or name",
    }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const matches = await providerData.lookupCustomer(ctx.tenantId, {
      phone: input.phone,
      email: input.email,
      name: input.name,
    });

    if (matches.length === 0) {
      return "No customer found matching that on your account.";
    }
    if (matches.length > 1) {
      const list = matches
        .slice(0, 8)
        .map((customer, index) => {
          const name = formatCustomerName(customer);
          const phone = customer.phone ? ` ${customer.phone}` : "";
          const email = customer.email ? ` ${customer.email}` : "";
          return `${index + 1}. ${name}${phone}${email}`;
        })
        .join("\n");
      return `Several customers match. Reply with a number or a more specific name:\n${list}`;
    }

    const customer = matches[0]!;
    const name = formatCustomerName(customer);
    const lines: string[] = [`Customer: ${name}`];

    const [emailSuppression, smsQueue, emailQueue] = await Promise.all([
      customer.email
        ? prisma.suppression.findUnique({
            where: {
              tenantId_channel_address: {
                tenantId: ctx.tenantId,
                channel: "email",
                address: customer.email.toLowerCase(),
              },
            },
            select: { reason: true, allowedAt: true },
          })
        : Promise.resolve(null),
      customer.phone
        ? prisma.outboundQueueItem.findMany({
            where: {
              tenantId: ctx.tenantId,
              toPhone: customer.phone,
              status: { in: ["approved", "pending_approval"] },
              scheduledFor: { gt: new Date() },
            },
            orderBy: { scheduledFor: "asc" },
            take: 5,
            select: {
              trigger: true,
              scheduledFor: true,
              channel: true,
              bodyHtml: true,
              status: true,
            },
          })
        : Promise.resolve([]),
      customer.email
        ? prisma.outboundQueueItem.findMany({
            where: {
              tenantId: ctx.tenantId,
              toEmail: customer.email,
              status: { in: ["approved", "pending_approval"] },
              scheduledFor: { gt: new Date() },
            },
            orderBy: { scheduledFor: "asc" },
            take: 5,
            select: {
              trigger: true,
              scheduledFor: true,
              channel: true,
              bodyHtml: true,
              status: true,
            },
          })
        : Promise.resolve([]),
    ]);

    if (emailSuppression && emailSuppression.allowedAt == null) {
      lines.push(
        `Email address is suppressed (${emailSuppression.reason}). Outbound email to them is blocked until you remove that suppression.`,
      );
    }

    const queued = [...smsQueue, ...emailQueue];
    if (queued.length > 0) {
      lines.push("", "Queued (deferred, still coming):");
      for (const item of queued) {
        const smsMeta = parseSmsQueueMeta(item.bodyHtml);
        const emailMeta = parseEmailQueueMeta(item.bodyHtml);
        const messageType =
          smsMeta?.messageType ?? emailMeta?.meta.messageType ?? null;
        const label = messageType ? catalogLabel(messageType) : item.trigger;
        lines.push(
          `- ${label} on ${item.channel} at ${item.scheduledFor.toISOString()} (${item.status}). This is deferred, not blocked.`,
        );
      }
    }

    if (input.bookingId) {
      const deliveries = await prisma.bookingCommunicationDelivery.findMany({
        where: { tenantId: ctx.tenantId, bookingId: input.bookingId },
        orderBy: { createdAt: "desc" },
        take: 8,
        select: {
          controlId: true,
          status: true,
          reason: true,
          channel: true,
          scheduledFor: true,
        },
      });
      if (deliveries.length > 0) {
        lines.push("", "Job communication records:");
        for (const row of deliveries) {
          const label = isCustomerCommunicationCatalogId(row.controlId)
            ? catalogLabel(row.controlId)
            : row.controlId;
          if (row.status === "failed") {
            lines.push(
              `- ${label} on ${row.channel}: DELIVERY FAILED. ${row.reason ?? "Carrier or inbox rejected it."} Policy did not block this; delivery did.`,
            );
          } else if (row.status === "skipped") {
            const deferred =
              row.reason &&
              DEFER_REASONS.includes(row.reason as ResolveSendDeferReason);
            if (deferred) {
              lines.push(
                `- ${label} on ${row.channel}: deferred until ${row.scheduledFor.toISOString()}. Still coming. ${row.reason}.`,
              );
            } else {
              lines.push(
                `- ${label} on ${row.channel}: skipped (${row.reason ?? "no reason stored"}).`,
              );
            }
          } else if (row.status === "queued") {
            lines.push(
              `- ${label} on ${row.channel}: queued for ${row.scheduledFor.toISOString()}. Still coming.`,
            );
          } else {
            lines.push(`- ${label} on ${row.channel}: ${row.status}.`);
          }
        }
      }
    }

    if (input.messageType) {
      const decision = await loadAndResolveSend({
        tenantId: ctx.tenantId,
        messageType: input.messageType,
        customerId: customerIdForOverrides(customer),
        bookingId: input.bookingId,
        customer: {
          phone: customer.phone,
          email: customer.email,
        },
      });
      lines.push("", ...explainDecision(decision, catalogLabel(input.messageType)));
      return lines.join("\n");
    }

    lines.push(
      "",
      "No specific message type was given. Say which message (review request, 24-hour confirmation, quote, invoice, status update) for the exact gate. The rows above are what is queued or recorded for them.",
    );
    return lines.join("\n");
  },
});
