// Delivers a gateway send that had to wait (debounce, quiet hours, the
// owner's stop window) at its time, unless it was merged or cancelled.

import { inngest } from "@/inngest/client";
import { GATEWAY_SEND_DUE_EVENT, gatewayDeps } from "@/lib/gateway/deps";
import { deliverDeferredSend } from "@/lib/gateway/send-to-customer";

export const gatewaySendDue = inngest.createFunction(
  { id: "gateway-send-due", retries: 3 },
  { event: GATEWAY_SEND_DUE_EVENT },
  async ({ event, step }) => {
    const { sendId, sendAt } = event.data as { sendId: string; sendAt: string };
    await step.sleepUntil("wait-for-send-time", new Date(sendAt));
    return step.run("deliver", () => deliverDeferredSend(sendId, gatewayDeps));
  },
);
