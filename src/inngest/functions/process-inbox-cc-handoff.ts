// Hands an email thread from Village to the provider by copying them in, so
// the customer and the provider can continue directly. One at a time per thread.

import { inngest } from "@/lib/inngest";
import { executeCcProviderHandoff } from "@/lib/inbox/cc-provider-handoff";
import { logger } from "@/lib/logger";

export type InboxCcHandoffEventData = {
  tenantId: string;
  threadId: string;
};

export const processInboxCcHandoff = inngest.createFunction(
  {
    id: "process-inbox-cc-handoff",
    retries: 2,
    concurrency: [{ key: "event.data.threadId", limit: 1 }],
  },
  { event: "comms/inbox.cc-handoff" },
  async ({ event, step }) => {
    const { tenantId, threadId } = event.data as InboxCcHandoffEventData;

    const result = await step.run("cc-provider-handoff", async () => {
      return executeCcProviderHandoff({ tenantId, threadId });
    });

    if (!result.ok) {
      logger.warn("inbox_cc_handoff.failed", {
        tenantId,
        threadId,
        reason: result.reason,
      });
      return { ok: false, reason: result.reason };
    }

    return { ok: true, messageId: result.messageId, alreadySent: result.alreadySent };
  },
);
