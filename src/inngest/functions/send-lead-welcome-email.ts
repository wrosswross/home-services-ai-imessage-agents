// Sends the welcome email when someone joins the waitlist.

import { inngest } from "@/lib/inngest";
import { sendLeadWelcomeNow } from "@/lib/lead-welcome/send";

export const sendLeadWelcomeEmail = inngest.createFunction(
  {
    id: "send-lead-welcome-email",
    retries: 2,
  },
  // Must match the event name the Village app emits from POST /api/beta-signup.
  // The Village app's inngest client declares this as "comms/waitlist.signup".
  { event: "comms/waitlist.signup" },
  async ({ event, step }) => {
    const { email } = event.data;

    const result = await step.run("send-lead-welcome", async () => {
      return sendLeadWelcomeNow(email);
    });

    return result;
  },
);
