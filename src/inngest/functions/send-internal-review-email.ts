// Inngest consumers for the three internal review notification events emitted by
// the Village app. Each turns the event payload into an owner-facing email via
// the internal-review send helpers. Pattern-matches send-lead-welcome-email.ts.

import { inngest } from "@/lib/inngest";
import {
  sendParentConsentReview,
  sendStudentVerificationReview,
  sendTrustDocumentReview,
} from "@/lib/internal-review/send";
import type {
  ParentConsentReviewData,
  StudentVerificationReviewData,
  TrustDocumentReviewData,
} from "@/lib/internal-review/build-emails";

export const sendStudentVerificationReviewEmail = inngest.createFunction(
  { id: "send-student-verification-review-email", retries: 2 },
  // Must match the event the Village app emits from the student-verification
  // submit route.
  { event: "comms/review.student-verification" },
  async ({ event, step }) => {
    const data = event.data as StudentVerificationReviewData;
    return step.run("send-student-verification-review", () =>
      sendStudentVerificationReview(data),
    );
  },
);

export const sendTrustDocumentReviewEmail = inngest.createFunction(
  { id: "send-trust-document-review-email", retries: 2 },
  { event: "comms/review.trust-document" },
  async ({ event, step }) => {
    const data = event.data as TrustDocumentReviewData;
    return step.run("send-trust-document-review", () =>
      sendTrustDocumentReview(data),
    );
  },
);

export const sendParentConsentReviewEmail = inngest.createFunction(
  { id: "send-parent-consent-review-email", retries: 2 },
  { event: "comms/review.parent-consent" },
  async ({ event, step }) => {
    const data = event.data as ParentConsentReviewData;
    return step.run("send-parent-consent-review", () =>
      sendParentConsentReview(data),
    );
  },
);
