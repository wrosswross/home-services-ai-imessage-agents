// Consumes the same `comms/review.parent-consent` event as
// send-internal-review-email.ts, but instead of emailing the owner, persists
// the durable legal artifact (Actor + ProviderParentLink + ConsentRecord) in
// the comms schema. Separate function (rather than folding into the email
// sender) so a failure in one never blocks the other. Inngest retries each
// independently.

import { inngest } from "@/lib/inngest";
import { recordParentConsent } from "@/lib/parent-consent/record-consent";
import type { ParentConsentReviewData } from "@/lib/internal-review/build-emails";

export const recordParentConsentFn = inngest.createFunction(
  { id: "record-parent-consent", retries: 3 },
  { event: "comms/review.parent-consent" },
  async ({ event, step }) => {
    const data = event.data as ParentConsentReviewData;
    return step.run("record-parent-consent", () => recordParentConsent(data));
  },
);
