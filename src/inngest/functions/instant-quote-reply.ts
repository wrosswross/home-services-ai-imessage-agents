import { findIdempotentDispatch } from "@/lib/delivery/dispatch-idempotency";
import { inngest } from "@/lib/inngest";
import { releaseFreeAgentReply } from "@/lib/instant-quote/free-reply-cap";
import {
  INSTANT_QUOTE_REPLY_EVENT,
  sendInstantQuoteHoldFollowUp,
  sendInstantQuoteReply,
  type InstantQuoteHoldFollowUpResult,
  type InstantQuoteReplyInput,
  type InstantQuoteReplyResult,
} from "@/lib/instant-quote/send-reply";
import {
  INSTANT_QUOTE_LATE_PICK_WAIT,
  INSTANT_QUOTE_TIME_PICKED_EVENT,
  INSTANT_QUOTE_TIME_PICK_WAIT_SECONDS,
  findRecordedTimePick,
  type InstantQuoteTimePick,
  type InstantQuoteTimePickedEventData,
} from "@/lib/instant-quote/time-pick";

/** The two step tools this flow uses, so tests can drive it without Inngest. */
export type InstantQuoteReplySteps = {
  run: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
  waitForEvent: (
    id: string,
    opts: { event: string; timeout: string; if: string },
  ) => Promise<{ data: InstantQuoteTimePickedEventData } | null>;
};

// Only a pick for this lead (and tenant) ends the wait.
const SAME_LEAD = "async.data.leadId == event.data.leadId && async.data.tenantId == event.data.tenantId";

const toPick = (evt: { data: InstantQuoteTimePickedEventData } | null): InstantQuoteTimePick | null =>
  evt
    ? {
        scheduledAt: evt.data.scheduledAt,
        label: evt.data.label,
        ...(evt.data.holdId ? { holdId: evt.data.holdId } : {}),
        ...(evt.data.via ? { via: evt.data.via } : {}),
      }
    : null;

/**
 * The text-back flow. One booking path per lead: the lead's single hold on the
 * event spine (hold-ledger.ts) decides what the customer is told.
 * 1. Wait up to INSTANT_QUOTE_TIME_PICK_WAIT_SECONDS for the customer to pick
 *    a time in the quiz. A pick recorded before the wait started is read from
 *    the event spine first; waitForEvent only sees events sent after it.
 * 2. Send one text: confirm the held time when they picked (no times offered),
 *    else offer open times.
 * 3. No pick yet: keep listening (INSTANT_QUOTE_LATE_PICK_WAIT). The event only
 *    wakes the flow; the hold is re-read from the spine. A quiz hold gets one
 *    short follow-up; a hold made by replying to the text was already answered
 *    in that thread, so nothing more is sent.
 */
export async function runInstantQuoteReply(
  input: InstantQuoteReplyInput,
  step: InstantQuoteReplySteps,
): Promise<InstantQuoteReplyResult & { followUp?: InstantQuoteHoldFollowUpResult }> {
  const leadId = input.leadId;
  const loadPick = (id: string) =>
    leadId
      ? step.run(id, () => findRecordedTimePick(input.tenantId, leadId))
      : Promise.resolve(null);

  let pick = await loadPick("load-time-pick");
  if (!pick && leadId) {
    pick = toPick(
      await step.waitForEvent("wait-for-time-pick", {
        event: INSTANT_QUOTE_TIME_PICKED_EVENT,
        timeout: `${INSTANT_QUOTE_TIME_PICK_WAIT_SECONDS}s`,
        if: SAME_LEAD,
      }),
    );
  }

  // null lets the send re-read the spine: it catches a pick that landed between
  // the wait timing out and this step.
  const reply = await step.run("send-instant-quote-reply", () =>
    sendInstantQuoteReply(input, { preferredTime: pick }),
  );
  if (!reply.ok && input.freeReplyLeadKey) {
    // Free plan: a reply that never went out (STOP, bad number) should not
    // use up one of the month's free replies.
    const leadKey = input.freeReplyLeadKey;
    await step.run("release-free-reply-slot", () =>
      releaseFreeAgentReply({ tenantId: input.tenantId, leadKey }),
    );
  }
  if (!reply.ok || reply.duplicate || reply.heldTime || !leadId) return reply;

  await step.waitForEvent("wait-for-late-time-pick", {
    event: INSTANT_QUOTE_TIME_PICKED_EVENT,
    timeout: INSTANT_QUOTE_LATE_PICK_WAIT,
    if: SAME_LEAD,
  });
  // Read the hold itself, not the event: it says which path won the lead.
  const late = await loadPick("load-late-time-pick");
  if (!late || late.via === "text") return reply;

  const followUp = await step.run("send-time-hold-follow-up", () =>
    sendInstantQuoteHoldFollowUp(input, late),
  );
  return { ...reply, followUp };
}

// First text to a customer who just finished an instant quote. Queued by
// receiveStorefrontLead the moment the quiz lands. Thrown errors (DB, network)
// retry; each send is idempotent per lead, so a retry never double-texts. A
// soft "not sent" (STOP, bad number) is final.
export const instantQuoteReply = inngest.createFunction(
  {
    id: "instant-quote-reply",
    retries: 2,
    onFailure: async ({ event }) => {
      const data = event.data.event.data as InstantQuoteReplyInput;
      if (!data.freeReplyLeadKey) return;
      // Out of retries before anything was sent: give the Free slot back.
      const prior = await findIdempotentDispatch(data.tenantId, data.idempotencyKey);
      if (prior) return;
      await releaseFreeAgentReply({ tenantId: data.tenantId, leadKey: data.freeReplyLeadKey });
    },
  },
  { event: INSTANT_QUOTE_REPLY_EVENT },
  async ({ event, step }) =>
    runInstantQuoteReply(
      event.data as InstantQuoteReplyInput,
      step as unknown as InstantQuoteReplySteps,
    ),
);
