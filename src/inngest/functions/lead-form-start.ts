import { inngest } from "@/lib/inngest";
import { startLeadFormThread, type LeadFormLocale } from "@/lib/prospect/lead-form-start";

/** The event POST /api/prospect/lead-form-start queues. */
export const LEAD_FORM_STARTED_EVENT = "comms/lead-form.started";

// Sends the lead form start texts off the request path. Safe to retry: the
// Blooio sends carry idempotency keys and the thread records that it went out.
export const leadFormStart = inngest.createFunction(
  { id: "lead-form-start", retries: 2 },
  { event: LEAD_FORM_STARTED_EVENT },
  async ({ event, step }) => {
    const { firstName, phoneE164, locale } = event.data as {
      firstName: string;
      phoneE164: string;
      locale?: LeadFormLocale;
    };
    return step.run("send-start-texts", () => startLeadFormThread({ firstName, phoneE164, locale }));
  },
);
