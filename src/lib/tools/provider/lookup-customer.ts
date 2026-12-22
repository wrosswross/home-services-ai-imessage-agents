import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { logger } from "@/lib/logger";
import { buildCustomerRecordCard, loadCustomerCardInput } from "@/lib/provider/customer-card";
import { loadCardLanguage } from "@/lib/tools/shared/card-copy";
import type { CustomerRecord } from "@/lib/provider/provider-data";
import * as providerData from "@/lib/provider/provider-data";
import { formatBookingWallClock, getProviderTimezone } from "@/lib/scheduling/timezone";
import { instantToWallClock } from "@/lib/scheduling/wall-clock";
import {
  toolResultWithUi,
  type ToolHandlerResult,
  type ToolUiOutput,
} from "@/lib/tools/shared/tool-ui-output";

function formatCustomer(c: CustomerRecord, index?: number): string {
  const prefix = index !== undefined ? `${index + 1}. ` : "";
  const name = [c.firstName, c.lastName].filter(Boolean).join(" ") || "Unknown";
  const location = [c.city, c.state].filter(Boolean).join(", ");
  const jobSummary =
    c.bookingsWithThisProvider === 0
      ? "no jobs yet"
      : `${c.bookingsWithThisProvider} job${c.bookingsWithThisProvider === 1 ? "" : "s"}`;
  // Booking times are wall-clock digits in UTC fields; read them as UTC.
  const lastJob = c.lastBookingAt
    ? `, last ${formatWallClockDay(c.lastBookingAt)}`
    : "";
  const nextJob = c.nextJob
    ? `, open job ${formatWallClockDay(c.nextJob.scheduledAt)} ${formatBookingWallClock(c.nextJob.scheduledAt)}` +
      (c.nextJob.amountCents !== null ? ` $${formatDollars(c.nextJob.amountCents)}` : "") +
      ` (${c.nextJob.status})`
    : "";
  const invoiceNote = c.lastInvoiceStatus ? `, invoice: ${c.lastInvoiceStatus}` : "";
  const note = c.clientNote ? `\n   Note: ${c.clientNote}` : "";
  const phone = c.phone ? ` - ${c.phone}` : "";
  const email = c.email ? ` - ${c.email}` : "";
  const crmId = c.crmCustomerId ? ` - crm:${c.crmCustomerId}` : "";
  const sourceTag = ` [${c.source}]`;

  return `${prefix}${name}${phone}${email}${crmId}${location ? ` - ${location}` : ""} - ${jobSummary}${lastJob}${nextJob}${invoiceNote}${sourceTag}${note}`;
}

function formatWallClockDay(d: Date): string {
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function formatDollars(cents: number): string {
  return cents % 100 === 0 ? (cents / 100).toLocaleString("en-US") : (cents / 100).toFixed(2);
}

export const lookupCustomer = createTool({
  name: "lookup_customer",
  description:
    "Find a customer on this provider's account. " +
    "Search by phone number, email address, or name (full or partial). " +
    "Searches booking/quote history, messaging contacts, and CRM records. " +
    "Returns contact info, booking history when available, last invoice status, " +
    "any saved note, and a source tag (booking | actor | crm).",
  parameters: z
    .object({
      phone: z
        .string()
        .optional()
        .describe("E.164 phone number, e.g. +14045551234"),
      email: z.string().email().optional().describe("Customer email address"),
      name: z
        .string()
        .optional()
        .describe("Full or partial name to match"),
    })
    .refine((v) => Boolean(v.phone ?? v.email ?? v.name), {
      message: "Provide at least one of phone, email, or name",
    }),
  handler: async ({ phone, email, name }, _opts): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    const results = await providerData.lookupCustomer(ctx.tenantId, {
      phone,
      email,
      name,
    });

    if (results.length === 0) {
      return "No customer found matching that on your account.";
    }

    if (results.length === 1) {
      const match = results[0]!;
      return toolResultWithUi(
        formatCustomer(match),
        await customerCard(ctx.tenantId, ctx.conversationId, match),
      );
    }

    return (
      `${results.length} matches - reply with a number to pick one:\n` +
      results.map((c, i) => formatCustomer(c, i)).join("\n")
    );
  },
});

/**
 * The "this customer" card for a single match. Fail-soft: the text answer
 * stands on its own, so a card query error only drops the card.
 */
async function customerCard(
  tenantId: string,
  conversationId: string,
  match: CustomerRecord,
): Promise<ToolUiOutput | null> {
  try {
    const now = new Date();
    const [timezone, language] = await Promise.all([
      getProviderTimezone(tenantId),
      loadCardLanguage(tenantId, conversationId),
    ]);
    const wallNow = instantToWallClock(now, timezone);
    const input = await loadCustomerCardInput(tenantId, match, wallNow);
    return input ? buildCustomerRecordCard(input, now, wallNow, language) : null;
  } catch (err) {
    logger.warn("lookup_customer.card_failed", {
      reason: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}
