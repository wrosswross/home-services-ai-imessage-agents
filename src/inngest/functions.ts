// Every Inngest function this app serves. The serve route and the replay
// harness (src/eval/replay) both use this list, so a new function is picked
// up by both.

import { processInboundSms } from "@/inngest/functions/process-inbound";
import { flushInboundCoalesce } from "@/inngest/functions/flush-inbound-coalesce";
import { processInboundEmail } from "@/inngest/functions/process-inbound-email";
import { handleEmailEvent } from "@/inngest/functions/handle-email-event";
import { notifyParentNewBooking } from "@/inngest/functions/notify-parent-new-booking";
import { quoteFollowUp } from "@/inngest/functions/quote-follow-up";
import { paymentReminder } from "@/inngest/functions/payment-reminder";
import { invoicePaidReceipt } from "@/inngest/functions/invoice-paid-receipt";
import { invoicePaidReview } from "@/inngest/functions/invoice-paid-review";
import { deferredReviewRequest } from "@/inngest/functions/deferred-review-request";
import { processOutboundQueue } from "@/inngest/functions/process-outbound-queue";
import { gatewaySendDue } from "@/inngest/functions/gateway-send-due";
import { digestDaily } from "@/inngest/functions/digest-daily";
import { digestWeekly } from "@/inngest/functions/digest-weekly";
import { digestMonthly } from "@/inngest/functions/digest-monthly";
import { provisionProviderInbox } from "@/inngest/functions/provision-provider-inbox";
import { onboardingCardReaction } from "@/inngest/functions/onboarding-card-reaction";
import { syncProviderIdentity } from "@/inngest/functions/sync-provider-identity";
import { provisionCrewMember } from "@/inngest/functions/provision-crew-member";
import { provisionCrewRevoke } from "@/inngest/functions/provision-crew-revoke";
import { reconcileProviderInboxes } from "@/inngest/functions/reconcile-provider-inboxes";
import { autoReviewRequest } from "@/inngest/functions/auto-review-request";
import { extractMemory } from "@/inngest/functions/extract-memory";
import { consolidateMemory } from "@/inngest/functions/consolidate-memory";
import {
  refreshCustomerDossier,
  refreshStaleDossiers,
} from "@/inngest/functions/refresh-customer-dossier";
import { seedClientNotes } from "@/inngest/functions/seed-client-notes";
import { syncDashboardQuote } from "@/inngest/functions/sync-dashboard-events";
import { searchLocalProviders } from "@/inngest/functions/search-local-providers";
import { processInboxDelegate } from "@/inngest/functions/process-inbox-delegate";
import { processInboxCcHandoff } from "@/inngest/functions/process-inbox-cc-handoff";
import { sendLeadWelcomeEmail } from "@/inngest/functions/send-lead-welcome-email";
import {
  sendStudentVerificationReviewEmail,
  sendTrustDocumentReviewEmail,
  sendParentConsentReviewEmail,
} from "@/inngest/functions/send-internal-review-email";
import { recordParentConsentFn } from "@/inngest/functions/record-parent-consent";
import { extractCommitmentsFn } from "@/inngest/functions/extract-commitments";
import { leadFormStart } from "@/inngest/functions/lead-form-start";
import { metaLeadStart } from "@/inngest/functions/meta-lead-start";
import { sweepDailyCleanup, sweepOpenLoops } from "@/inngest/functions/sweep-open-loops";
import { recordLeadActivityFn } from "@/inngest/functions/record-lead-activity";
import { sweepGroupRepair } from "@/inngest/functions/sweep-group-repair";
import {
  bookingInviteCreated,
  bookingInviteRescheduled,
  bookingInviteCancelled,
} from "@/inngest/functions/booking-calendar-invites";
import { bookingRescheduleNotify } from "@/inngest/functions/booking-reschedule-notify";
import { agreementVisitReminder } from "@/inngest/functions/agreement-visit-reminder";
import { planRenewalAsks } from "@/inngest/functions/plan-renewal-asks";
import { planOfferAfterJob } from "@/inngest/functions/plan-offer-after-job";
import { planRenewalsStopped } from "@/inngest/functions/plan-renewals-stopped";
import { routeDayAhead } from "@/inngest/functions/route-day-ahead";
import {
  handleBlooioSafetyEvent,
  reconcileBlooioDelivery,
} from "@/inngest/functions/reconcile-blooio-delivery";
import { jobStatusSideEffects } from "@/inngest/functions/job-status-side-effects";
import { purgeStaleProspects } from "@/inngest/functions/purge-stale-prospects";
import { instantQuoteReply } from "@/inngest/functions/instant-quote-reply";
import { storefrontLeadAlert } from "@/inngest/functions/storefront-lead-alert";

export const inngestFunctions = [
  processInboundSms,
  flushInboundCoalesce,
  processInboundEmail,
  handleEmailEvent,
  notifyParentNewBooking,
  quoteFollowUp,
  paymentReminder,
  invoicePaidReceipt,
  invoicePaidReview,
  deferredReviewRequest,
  processOutboundQueue,
  gatewaySendDue,
  digestDaily,
  digestWeekly,
  digestMonthly,
  provisionProviderInbox,
  onboardingCardReaction,
  syncProviderIdentity,
  provisionCrewMember,
  provisionCrewRevoke,
  reconcileProviderInboxes,
  autoReviewRequest,
  extractMemory,
  consolidateMemory,
  refreshCustomerDossier,
  refreshStaleDossiers,
  seedClientNotes,
  syncDashboardQuote,
  searchLocalProviders,
  processInboxDelegate,
  processInboxCcHandoff,
  sendLeadWelcomeEmail,
  sendStudentVerificationReviewEmail,
  sendTrustDocumentReviewEmail,
  sendParentConsentReviewEmail,
  recordParentConsentFn,
  extractCommitmentsFn,
  sweepOpenLoops,
  sweepDailyCleanup,
  recordLeadActivityFn,
  leadFormStart,
  metaLeadStart,
  sweepGroupRepair,
  purgeStaleProspects,
  bookingInviteCreated,
  bookingInviteRescheduled,
  bookingInviteCancelled,
  bookingRescheduleNotify,
  agreementVisitReminder,
  planRenewalAsks,
  planOfferAfterJob,
  planRenewalsStopped,
  routeDayAhead,
  reconcileBlooioDelivery,
  handleBlooioSafetyEvent,
  jobStatusSideEffects,
  instantQuoteReply,
  storefrontLeadAlert,
];
