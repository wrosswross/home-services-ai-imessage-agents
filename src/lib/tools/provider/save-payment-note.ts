import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { recordsEditKey, setPaymentNote } from "@/lib/village/records-client";
import { formatRecordResult } from "@/lib/tools/shared/record-result";

// How this owner's customers pay outside Village. Shown on the
// invoice page and in reminders while card payments are not set up.
export const savePaymentNote = createTool({
  name: "save_payment_note",
  description:
    "Save how the owner's customers pay them when not by card, in their words: \"Venmo @tobin\", \"Zelle 555-0101\", \"cash at the job\". " +
    "It shows on their invoices and reminders instead of a card button. Pass an empty note to clear it.",
  parameters: z.object({
    note: z.string().max(280).describe("The payment instructions, short, as the customer should read them"),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const res = await setPaymentNote(ctx.tenantId, input.note.trim(), recordsEditKey("payment_note"));
    if (!res.ok) {
      return formatRecordResult({
        ok: false,
        summary: `the payment note wasn't saved (${res.error})`,
        record: { code: res.code },
        customerNotified: null,
        next: "Tell the owner it didn't save, in one line.",
      });
    }
    return formatRecordResult({
      ok: true,
      summary: res.note ? `Saved: customers will see "${res.note}" on invoices and reminders.` : "Cleared the payment note.",
      record: { note: res.note, cardPaymentsReady: res.cardPaymentsReady },
      customerNotified: null,
      next: "Confirm in a few words and carry on with what they asked (e.g. send the reminder).",
    });
  },
});
