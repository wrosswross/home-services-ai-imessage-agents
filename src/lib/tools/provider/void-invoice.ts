// Cancel a duplicate invoice through Village, with the reason kept provider-side.
// Never used for a correction (that is update_invoice) and never on a paid one.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { formatRecordResult } from "@/lib/tools/shared/record-result";
import { pickOpenInvoice } from "@/lib/tools/provider/update-invoice";
import { recordsEditKey, voidInvoice as voidVillageInvoice } from "@/lib/village/records-client";

export const voidInvoice = createTool({
  name: "void_invoice",
  description:
    "Cancel an invoice that should not exist, such as a duplicate. Not for corrections: use update_invoice. " +
    "Paid invoices can't be voided. Nothing is sent to the customer.",
  parameters: z.object({
    invoiceNumber: z.string().describe("e.g. VLG-0034"),
    reason: z.string().describe("Why, in a few words, e.g. 'duplicate of VLG-0032'"),
  }),
  handler: async (input): Promise<string> => {
    const ctx = requireCtx();
    const target = await pickOpenInvoice(ctx.tenantId, { invoiceNumber: input.invoiceNumber });
    if ("ask" in target) return target.ask;
    if ("none" in target) return `${target.none} It may already be paid or cancelled. Nothing was changed.`;

    const res = await voidVillageInvoice(
      ctx.tenantId,
      target.id,
      input.reason,
      recordsEditKey("invoices.void"),
    );
    if (!res.ok) {
      return formatRecordResult({
        ok: false,
        summary: `${target.invoiceNumber} was not voided: ${res.error}`,
        record: null,
        customerNotified: null,
      });
    }
    return formatRecordResult({
      ok: true,
      summary: `Voided ${res.invoice.invoiceNumber}.`,
      record: { invoiceId: res.invoice.id, invoiceNumber: res.invoice.invoiceNumber, status: res.invoice.status },
      customerNotified: null,
      next: "Confirm in one line. The customer was not told.",
    });
  },
});
