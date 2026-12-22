import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { deliverCustomerSms } from "@/lib/delivery/deliver-customer-sms";
import { resolveImpliedCustomerName } from "@/lib/inbox/resolve-implied-customer";
import { logger } from "@/lib/logger";
import * as publicWrite from "@/lib/provider/public-write";
import {
  formatToolFailed,
  formatToolOk,
} from "@/lib/tools/shared/format-tool-result";
import { requestPlanCardLink } from "@/lib/village/card-link-client";

/**
 * Texts the homeowner Village's save-a-card link for the new plan. Village
 * makes the link and writes the text; saving the card there turns autopay on
 * for the plan. Comms never writes autopay state. Returns one line
 * for the tool result, so Vinny tells the owner what happened.
 */
async function sendCardLink(input: {
  tenantId: string;
  agreementId: string;
  customerId: string;
  customerPhone: string | null;
  customerName: string;
}): Promise<string> {
  const link = await requestPlanCardLink({
    providerProfileId: input.tenantId,
    serviceAgreementId: input.agreementId,
  });
  if (!link.ok) return `Card link not sent: ${link.error}.`;
  if (!link.available) return `Card link not sent: ${link.message}`;
  if (!input.customerPhone) {
    return `Card link not sent: ${input.customerName} has no mobile number on file. Their link: ${link.url}`;
  }
  const sent = await deliverCustomerSms({
    tenantId: input.tenantId,
    phoneE164: input.customerPhone,
    body: link.smsBody,
    // One card link per plan from this tool, however often the turn retries.
    idempotencyKey: `autopay-card-link:${input.agreementId}`,
    messageType: "agreementNotices",
    customerId: input.customerId,
  });
  if (!sent.ok) {
    logger.warn("lock_standing_plan.card_link_not_sent", {
      tenantId: input.tenantId,
      agreementId: input.agreementId,
      reason: sent.reason,
    });
    return `Card link not sent (${sent.reason}). Their link: ${link.url}`;
  }
  return "queued" in sent && sent.queued
    ? `Card link to ${input.customerName} is queued for the morning (quiet hours).`
    : `Card link texted to ${input.customerName}. Autopay turns on when they save a card.`;
}

const BASE_DESCRIPTION =
  "Lock a standing weekly plan after the provider agrees: same service on a repeating weekday window for N months. " +
  "Creates the recurrence rule, the service agreement, and the first visit. " +
  "Use when they say every Monday 9 to 11:30 for 6 months (or similar). " +
  "Do not use for a one-off visit (send_calendar_invite). Confirm with the provider first.";

const AUTOPAY_DESCRIPTION =
  " When the provider wants the customer to pay automatically by card, set autopayRequested: " +
  "Village texts the customer a link to save a card on a secure page. Never ask for or take card numbers in chat.";

const planParameters = z.object({
  customerName: z
    .string()
    .describe("Customer full name, or she/he if already implied"),
  dayOfWeek: z
    .number()
    .int()
    .min(0)
    .max(6)
    .describe("0=Sunday … 6=Saturday. Monday is 1."),
  startHour: z
    .number()
    .int()
    .min(0)
    .max(23)
    .describe("Window start hour, 24h (9 for 9am)"),
  startMinute: z.number().int().min(0).max(59).optional(),
  endHour: z
    .number()
    .int()
    .min(0)
    .max(23)
    .describe("Window end hour (11 for 11:30)"),
  endMinute: z.number().int().min(0).max(59).optional(),
  months: z
    .number()
    .int()
    .min(1)
    .max(24)
    .describe("How many months the plan runs"),
  priceCents: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Recurring price in cents. Defaults to last house-wash price if omitted.",
    ),
  serviceName: z.string().optional().describe("Defaults to House wash"),
});

const autopayParameters = planParameters.extend({
  autopayRequested: z
    .boolean()
    .optional()
    .describe(
      "True when the provider wants this customer charged automatically after each visit. " +
        "Texts the customer Village's save-a-card link. Card numbers never go in chat.",
    ),
});

type PlanInput = z.infer<typeof autopayParameters>;

async function lockPlan(
  input: PlanInput,
  offerCardLink: boolean,
): Promise<string> {
  const ctx = requireCtx();
  const implied = await resolveImpliedCustomerName({
    tenantId: ctx.tenantId,
    conversationId: ctx.conversationId,
    customerName: input.customerName,
  });
  if (implied.status === "confirm" || implied.status === "unknown") {
    return implied.message;
  }

  const startMinute = input.startMinute ?? 0;
  const endMinute = input.endMinute ?? 0;
  const startMin = input.startHour * 60 + startMinute;
  const endMin = input.endHour * 60 + endMinute;
  if (endMin <= startMin) {
    return "The end time must be after the start time. What window should I lock?";
  }

  try {
    const result = await publicWrite.lockStandingPlan({
      tenantId: ctx.tenantId,
      customerName: implied.name,
      dayOfWeek: input.dayOfWeek,
      startMinuteOfDay: startMin,
      endMinuteOfDay: endMin,
      months: input.months,
      priceCents: input.priceCents ?? 29900,
      serviceName: input.serviceName ?? "House wash",
    });
    const cardLine =
      offerCardLink && input.autopayRequested
        ? ` ${await sendCardLink({
            tenantId: ctx.tenantId,
            agreementId: result.agreementId,
            customerId: result.customerId,
            customerPhone: result.customerPhone,
            customerName: implied.name,
          })}`
        : "";
    return formatToolOk(
      `Standing plan locked for ${implied.name}: every ${result.weekdayLabel} ` +
        `${result.windowLabel} for ${input.months} months. ` +
        `First visit ${result.firstStartLabel}. Agreement ${result.agreementId}. ` +
        `First booking ${result.bookingId}.${cardLine}`,
    );
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return formatToolFailed(`could not lock the standing plan (${reason})`);
  }
}

/**
 * Two shapes of one tool: with the card-link option only when autopay is
 * live for this owner (Village's rollout flag and a Lite or Pro plan), so
 * Vinny never offers a payment Village can't take. compose.ts picks one.
 */
export const lockStandingPlan = createTool({
  name: "lock_standing_plan",
  description: BASE_DESCRIPTION,
  parameters: planParameters,
  handler: async (input): Promise<string> => lockPlan(input, false),
});

export const lockStandingPlanWithAutopay = createTool({
  name: "lock_standing_plan",
  description: BASE_DESCRIPTION + AUTOPAY_DESCRIPTION,
  parameters: autopayParameters,
  handler: async (input): Promise<string> => lockPlan(input, true),
});
