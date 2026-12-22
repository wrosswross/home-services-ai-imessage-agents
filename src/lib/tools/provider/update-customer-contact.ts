import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { logger } from "@/lib/logger";
import * as publicWrite from "@/lib/provider/public-write";
import { formatToolFailed, formatToolOk } from "@/lib/tools/shared/format-tool-result";

export const updateCustomerContact = createTool({
  name: "update_customer_contact",
  description:
    "Update a CRM customer's email and/or phone. " +
    "Use after draft_invoice or draft_quote reports Needs contact, or when the " +
    "provider supplies a missing channel. Also re-hydrates linked draft invoices " +
    "and draft quotes so Approve & Send can deliver. Provide customerId " +
    "(preferred) or customerName, plus email and/or phone.",
  parameters: z
    .object({
      customerId: z.string().uuid().optional().describe("CRM public.customers id"),
      customerName: z.string().optional().describe("CRM name match when id is unknown"),
      email: z.string().email().optional(),
      phone: z.string().optional(),
    })
    .refine((v) => Boolean(v.customerId ?? v.customerName), {
      message: "Provide customerId or customerName",
    })
    .refine((v) => Boolean(v.email ?? v.phone), {
      message: "Provide at least one of email or phone",
    }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();

    try {
      const result = await publicWrite.updateCustomerContact({
        tenantId: ctx.tenantId,
        customerId: input.customerId ?? null,
        customerName: input.customerName ?? null,
        email: input.email ?? null,
        phone: input.phone ?? null,
      });

      const channels = [
        result.email ? `email ${result.email}` : null,
        result.phone ? `phone ${result.phone}` : null,
      ].filter(Boolean);

      return formatToolOk(
        [
          `Updated CRM contact for ${result.name}.`,
          `Now on file: ${channels.join(", ")}.`,
          result.draftsUpdated > 0
            ? `Re-hydrated ${result.draftsUpdated} draft invoice/quote(s). Ready for Approve & Send.`
            : "No open draft invoices or quotes needed updating - draft again if needed, then Approve & Send.",
        ].join("\n"),
      );
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      logger.error("update_customer_contact.failed", {
        err: reason,
        tenantId: ctx.tenantId,
      });
      return formatToolFailed(reason);
    }
  },
});
