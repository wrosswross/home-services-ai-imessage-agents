import { inngest } from "@/lib/inngest";
import {
  alertFounderMetaLead,
  isMetaLeadTooOld,
  metaLeadSendAt,
  startMetaLeadThread,
  type MetaLeadStartInput,
  type MetaLeadStartResult,
} from "@/lib/prospect/meta-lead-start";

/** The event POST /api/prospect/meta-lead-start queues. */
export const META_LEAD_STARTED_EVENT = "comms/meta-lead.started";

// Texts a lead from Village's own Facebook or Instagram form off the request
// path, then tells the founder. A fresh lead goes at any hour; an older one due in
// quiet hours waits for 8am and uses the late copy. Safe to retry: finished steps are memoized, the Blooio sends
// carry idempotency keys, and the thread records that the start went out.
export const metaLeadStart = inngest.createFunction(
  { id: "meta-lead-start", retries: 2 },
  { event: META_LEAD_STARTED_EVENT },
  async ({ event, step }) => {
    const input = event.data as MetaLeadStartInput;
    // Every clock decision is made once, in a step, so a replay after the
    // quiet-hours sleep takes the same branch it took the first time.
    const plan = await step.run("send-at", () => {
      const now = new Date();
      if (input.tooOld || isMetaLeadTooOld(input.leadCreatedAt, now)) {
        return { tooOld: true as const, sendAt: now.toISOString(), held: false };
      }
      const at = metaLeadSendAt(input, now);
      return { tooOld: false as const, sendAt: at.toISOString(), held: at.getTime() > now.getTime() };
    });
    if (plan.tooOld) {
      await step.run("alert-will", () => alertFounderMetaLead(input, { status: "too_old" }));
      return { status: "too_old" as const };
    }
    if (plan.held) await step.sleepUntil("quiet-hours", plan.sendAt);

    let outcome: MetaLeadStartResult | { status: "send_failed" };
    try {
      outcome = await step.run("send-first-text", () =>
        startMetaLeadThread(input, { heldForQuietHours: plan.held }),
      );
    } catch {
      // Out of retries: The founder still hears about the lead and calls them.
      outcome = { status: "send_failed" };
    }
    await step.run("alert-will", () => alertFounderMetaLead(input, outcome));
    return outcome;
  },
);
