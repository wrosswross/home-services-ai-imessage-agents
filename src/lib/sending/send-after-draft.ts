// What happens to a quote or invoice right after Vinny drafts it:
// - the owner said to send it in the same message: it is queued now;
// - the owner said yes to auto-send before: it is queued now;
// - the owner was never asked: Vinny asks once, and any yes sends it and
//   turns auto-send on;
// - the owner said no to auto-send: Vinny asks "should I send it?" as before.
// A paid receipt is only sent when the owner asks for it.

import { clearPendingDocumentSend, setPendingDocumentSend } from "@/lib/inbox/pending-document-send";
import { SEND_QUEUED_MARKER } from "@/lib/sending/send-markers";
import { logger } from "@/lib/logger";
import { AUTO_SEND_QUESTION, readAutoSendDocuments } from "@/lib/sending/auto-send-preference";
import { describeQueuedSendForThread, queueDocumentSend } from "@/lib/sending/queue-document-send";
import type { DocumentKind } from "@/lib/sending/sendable-document";

export type AfterDraft = {
  /** Replaces the default send question in the draft tool's result. */
  sendInstruction: string | undefined;
  queued: boolean;
};

export async function sendAfterDraft(input: {
  tenantId: string;
  conversationId: string;
  kind: DocumentKind;
  documentId: string;
  token: string;
  customerName: string;
  /** "invoice Sandra $85 and send it", "bill her", "send her a receipt". */
  ownerAskedToSend: boolean;
  isPaid: boolean;
}): Promise<AfterDraft> {
  const pending = (extra: { askedAutoSend?: boolean; askedException?: boolean; receipt?: boolean } = {}) =>
    setPendingDocumentSend(input.conversationId, {
      kind: input.kind,
      token: input.token,
      documentId: input.documentId,
      customerName: input.customerName,
      createdAt: new Date().toISOString(),
      ...extra,
    }).catch((err) => logger.warn("send_after_draft.pending_failed", { err: String(err) }));

  let wantSend = input.ownerAskedToSend;
  let preference: boolean | null = null;
  if (!wantSend && !input.isPaid) {
    preference = await readAutoSendDocuments(input.tenantId).catch(() => false);
    wantSend = preference === true;
  }

  if (wantSend) {
    const result = await queueDocumentSend({
      tenantId: input.tenantId,
      conversationId: input.conversationId,
      kind: input.kind,
      document: { id: input.documentId },
    });
    // A new draft supersedes any older pending send in this thread.
    if (result.status === "ask_first") await pending({ askedException: true });
    else await clearPendingDocumentSend(input.conversationId).catch(() => undefined);
    const queued = result.status === "queued" || result.status === "already_queued";
    return {
      sendInstruction:
        `${queued ? `${SEND_QUEUED_MARKER}. ` : ""}Sending was handled in this same call. ${await describeQueuedSendForThread(result, input.conversationId)}` +
        (input.ownerAskedToSend ? "" : " (They turned on sending as soon as documents are made.)"),
      queued,
    };
  }

  if (input.isPaid) {
    await pending({ receipt: true });
    return {
      sendInstruction:
        "Nothing was sent. A receipt goes to the customer only if the owner asks; on that ask, call send_invoice with Token.",
      queued: false,
    };
  }

  if (preference === null) {
    await pending({ askedAutoSend: true });
    return {
      sendInstruction:
        `End with exactly this one question: "${
          input.kind === "quote" ? AUTO_SEND_QUESTION.replace("invoices", "quotes and invoices") : AUTO_SEND_QUESTION
        }" ` +
        "Any yes (ok, sure, yep, 👍) sends this one and turns that on; it is handled automatically.",
      queued: false,
    };
  }

  await pending();
  return { sendInstruction: undefined, queued: false };
}
