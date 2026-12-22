import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { resolveImpliedCustomerName } from "@/lib/inbox/resolve-implied-customer";
import * as publicWrite from "@/lib/provider/public-write";
import { formatBookingWallClock } from "@/lib/scheduling/timezone";
import {
  formatToolFailed,
  formatToolOk,
} from "@/lib/tools/shared/format-tool-result";

function dollars(cents: number): string {
  return cents % 100 === 0 ? `$${(cents / 100).toLocaleString("en-US")}` : `$${(cents / 100).toFixed(2)}`;
}

export const updateJobPrice = createTool({
  name: "update_job_price",
  description:
    "Change the price on a customer's existing booked job (the job on the calendar, not a quote or invoice). " +
    "Use when the provider says change Matt's job to $400. Pass customerName so you change THEIR job. " +
    "Does not message the customer. Draft the invoice or receipt afterwards if they want one.",
  parameters: z.object({
    customerName: z.string().describe("Whose job to reprice"),
    amountDollars: z
      .number()
      .positive()
      .describe("New job price in dollars, e.g. 400 for $400"),
  }),
  handler: async (input): Promise<string> => {
    const ctx = requireCtx();
    const implied = await resolveImpliedCustomerName({
      tenantId: ctx.tenantId,
      conversationId: ctx.conversationId,
      customerName: input.customerName,
    });
    if (implied.status === "confirm" || implied.status === "unknown") {
      return implied.message;
    }

    const amountCents = Math.round(input.amountDollars * 100);
    try {
      const result = await publicWrite.updateBookedJobPrice({
        tenantId: ctx.tenantId,
        customerName: implied.name,
        amountCents,
      });
      const day = result.scheduledAt.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      });
      const was =
        result.previousAmountCents !== null ? ` (was ${dollars(result.previousAmountCents)})` : "";
      return formatToolOk(
        `${implied.name}'s ${day} ${formatBookingWallClock(result.scheduledAt)} job is now ${dollars(amountCents)}${was}. Customer not notified.`,
      );
    } catch (err) {
      if (err instanceof publicWrite.VillageJobWriteError && err.message.startsWith("ASK FIRST")) {
        return err.message;
      }
      const reason = err instanceof Error ? err.message : String(err);
      return formatToolFailed(`could not change ${implied.name}'s job price (${reason})`);
    }
  },
});
