import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import {
  checkCustomerWriteScope,
  inFlightForWriteGuard,
} from "@/lib/inbox/customer-write-guard";
import { findInFlightCustomerGroup } from "@/lib/inbox/in-flight-customer-group";
import { logger } from "@/lib/logger";
import { describeQueuedSendForThread, queueDocumentSend } from "@/lib/sending/queue-document-send";
import { loadSendableDocument } from "@/lib/sending/sendable-document";
import { formatToolFailed } from "@/lib/tools/shared/format-tool-result";

// A send request sends, after a 60-second hold the owner can
// cancel. Same path as a "yes" to the send question (queueDocumentSend).
export const sendQuote = createTool({
  name: "send_quote",
  description:
    "Send an existing quote to the customer (text and/or email). It goes out after a one-minute hold; " +
    "the owner can say cancel to stop it. Call it whenever the owner asks to send, bill, or text them the quote " +
    "(\"send it\", \"bill her\", \"text her the quote\", a yes to your send question). Pass the Token from draft_quote. " +
    "Do not recreate the quote. If the result starts with ASK FIRST, ask that one question and call again with confirmed: true on yes. " +
    "Pass customerName when the provider named who this goes to; if a different customer is live in a group and you omit it, the send is held and you get a question instead.",
  parameters: z.object({
    token: z.string().describe("Quote token from the prior draft_quote result"),
    customerName: z
      .string()
      .optional()
      .describe("The customer the provider named when approving this send, if any"),
    confirmed: z
      .boolean()
      .optional()
      .describe("true only after the owner said yes to an ASK FIRST question about this send"),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const token = typeof input.token === "string" ? input.token.trim() : "";
    if (!token) return "I need the quote Token from draft_quote to send it.";

    const doc = await loadSendableDocument(ctx.tenantId, "quote", { token });
    if (!doc) {
      return formatToolFailed(`no quote found for token ${token}. Tell the provider and do NOT claim it was sent.`);
    }

    const inFlight = await findInFlightCustomerGroup(ctx.tenantId);
    const writeScope = checkCustomerWriteScope({
      // Ctx has no inbound body. The model passes the name the provider used.
      providerMessage: typeof input.customerName === "string" ? input.customerName : "",
      targetDisplayName: doc.customerName,
      inFlight: inFlightForWriteGuard(inFlight),
    });
    if (!writeScope.allowed) return writeScope.question;

    try {
      const result = await queueDocumentSend({
        tenantId: ctx.tenantId,
        conversationId: ctx.conversationId,
        kind: "quote",
        document: { id: doc.id },
        confirmed: input.confirmed === true,
      });
      return describeQueuedSendForThread(result, ctx.conversationId);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      logger.error("send_quote.failed", { err: reason, tenantId: ctx.tenantId, token });
      return formatToolFailed(
        `could not send the quote (${reason.slice(0, 160)}). Tell the provider and do NOT claim it was sent.`,
      );
    }
  },
});
