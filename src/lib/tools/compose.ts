// Tool registry composition: the tools one agent run may call.
//
// composeTools(mode, prefs, role) builds the list per request, so the model
// only ever sees tools the sender is allowed to use:
//   - homeowner_dm: intake only (find a pro, availability, callbacks, photos).
//   - customer_group: the attributed customer's own bookings, quotes and
//     scheduling. When the sender is the provider, quote and invite tools too.
//   - provider_dm: the owner's full set of reads and writes, narrowed by the
//     owner's settings (prefs) and by capability gates.
//   - crew_dm and team_group: schedule reads and job status, never money.
//   - parent_dm: read-only tools scoped to the minor provider.
// The current list per mode is generated into docs/tools.md (pnpm docs:tools).

import type { ConversationMode, ParticipantRole } from "@prisma/client";
import { Tool } from "@inngest/agent-kit";

import type { ProviderToolPrefs } from "@/lib/settings/tool-policy";
import { ALWAYS_ON_PROVIDER_TOOLS } from "@/lib/settings/capabilities";
import {
  AUTOPAY_GATED_TOOL_NAMES,
  autopayToolsEnabled,
  META_LEAD_ADS_GATED_TOOL_NAMES,
} from "@/lib/settings/tool-policy";

import { webResearch } from "./homeowner/web-research";
import { photoTriage } from "./homeowner/photo-triage";
import { findLocalPros } from "./homeowner/find-local-pros";
import { recordTaskFact } from "./homeowner/record-task-fact";
import { recordIdentity } from "./homeowner/record-identity";
import { requestCallback } from "./homeowner/request-callback";
import { requestScopeChange } from "./homeowner/request-scope-change";
import { getReviewsDigest } from "./homeowner/get-reviews-digest";
import { checkSchedulingAvailability } from "./homeowner/check-scheduling-availability";
import { holdCalendarSlot } from "./homeowner/hold-calendar-slot";
import { requestQuotedTime } from "./homeowner/request-quoted-time";
import { getProviderServiceMenu } from "./homeowner/get-provider-service-menu";
import { getProviderContact } from "./homeowner/get-provider-contact";
import { offerProviderEmailIntro } from "./homeowner/offer-provider-email-intro";
import { getProviderEmail } from "./homeowner/get-provider-email";
import { respondToQuoteTool } from "./homeowner/respond-to-quote";
import { lookupMyBookings } from "./homeowner/lookup-my-bookings";
import { answerPlanRenewal } from "./homeowner/answer-plan-renewal";
import { answerPlanOffer } from "./homeowner/answer-plan-offer";
import { answerRouteMove } from "./homeowner/answer-route-move";

// Read tools
import { getRoute } from "./provider/get-route";
import { getTodaySchedule } from "./provider/get-today-schedule";
import { getUpcomingBookings } from "./provider/get-upcoming-bookings";
import { lookupCustomer } from "./provider/lookup-customer";
import { getCustomerSummary } from "./provider/get-customer-summary";
import { listRecentQuotes } from "./provider/list-recent-quotes";
import { listRecentInvoices } from "./provider/list-recent-invoices";
import { getServiceMenu } from "./provider/get-service-menu";
import { getBusinessSnapshot } from "./provider/get-business-snapshot";
import { getProfitBreakdown } from "./provider/get-profit-breakdown";
import { getRevenueByCustomerTool } from "./provider/get-revenue-by-customer";
import { getStorefrontViews } from "./provider/get-storefront-views";
import { getGrowthCheck } from "./provider/get-growth-check";
import { getLeadFunnelTool } from "./provider/get-lead-funnel";
import { getBillingLink } from "./provider/get-billing-link";
import { sendBookingPageKitTool } from "./provider/send-booking-page-kit";
import { getLinkCheck, sendClaimLink, textFounderTool } from "./provider/link-check";
import { getCrewCosts } from "./provider/get-crew-payouts";
import { getCrewPayroll } from "./provider/get-crew-payroll";
import { getCrewRoster } from "./provider/get-crew-roster";
import { getCrewSchedule } from "./provider/get-crew-schedule";
import { recordProviderFact } from "./provider/record-provider-fact";
import { getInboxBriefingTool } from "./provider/get-inbox-briefing";
import { listNeedsYou } from "./provider/list-needs-you";
import { listUnreadCustomerThreadsTool } from "./provider/list-unread-customer-threads";
import { getAvailability } from "./provider/get-availability";
import { getTodoList } from "./provider/todo/get-todo-list";
import { focusTodoItem } from "./provider/todo/focus-todo-item";
import { updateTodoItem } from "./provider/todo/update-todo-item";

// Parent tools
import { getMinorSchedule } from "./parent/get-minor-schedule";
import { getMinorNextJob } from "./parent/get-minor-next-job";
import { getMinorEarningsSummary } from "./parent/get-minor-earnings-summary";
import { getMinorJobHistory } from "./parent/get-minor-job-history";
import { getMinorStatus } from "./parent/get-minor-status";

// Write tools (create_* merged into draft_*: make, do not send)
import { sendQuote } from "./provider/send-quote";
import { sendInvoice } from "./provider/send-invoice";
import { draftQuote } from "./provider/draft-quote";
import { draftInvoice } from "./provider/draft-invoice";
import { recordPayment } from "./provider/record-payment";
import { updateInvoice } from "./provider/update-invoice";
import { voidInvoice } from "./provider/void-invoice";
import { updateQuote } from "./provider/update-quote";
import { withdrawQuote } from "./provider/withdraw-quote";
import { getLead } from "./provider/get-lead";
import { setLeadStatus } from "./provider/set-lead-status";
import { undoLeadStatus } from "./provider/undo-lead-status";
import { updateExpense } from "./provider/update-expense";
import { deleteExpense } from "./provider/delete-expense";
import { sendPaymentReminder } from "./provider/send-payment-reminder";
import { savePaymentNote } from "./provider/save-payment-note";
import { setQuoteScheduling } from "./provider/set-quote-scheduling";
import { markJobStatus } from "./provider/mark-job-status";
import { reportJobExecution } from "./crew/report-job-execution";
import { setTimeOff } from "./provider/set-time-off";
import { updateAvailability } from "./provider/update-availability";
import { recordClientNote } from "./provider/record-client-note";
import { addJobExpense } from "./provider/add-job-expense";
import { allocateExpenseAcrossJobs } from "./provider/allocate-expense-across-jobs";
import { getExpenseSummary } from "./provider/get-expense-summary";
import { extractQuoteLineItems } from "./provider/extract-quote-line-items";
import { importCustomerSpreadsheet } from "./provider/import-customer-spreadsheet";
import { undoImport } from "./provider/undo-import";
import { getLeadFormMatches } from "./provider/meta-forms/get-lead-form-matches";
import { fixLeadFormMatch } from "./provider/meta-forms/fix-lead-form-match";
import { undoLeadFormFix } from "./provider/meta-forms/undo-lead-form-fix";
import { updateCustomerContact } from "./provider/update-customer-contact";

// Outreach tools
import { draftSeasonalOutreach } from "./provider/draft-seasonal-outreach";
import { approveOutreach } from "./provider/approve-outreach";
import { sendCalendarInvite } from "./provider/send-calendar-invite";
import { createJobTool } from "./provider/create-job";
import { checkCalendarVisibility } from "./provider/check-calendar-visibility";
import { rescheduleCalendarInvite } from "./provider/reschedule-calendar-invite";
import { cancelCalendarInvite } from "./provider/cancel-calendar-invite";
import { lockStandingPlan, lockStandingPlanWithAutopay } from "./provider/lock-standing-plan";
import { getAutopayStatus } from "./provider/get-autopay-status";
import { moveBookedJob } from "./provider/move-booked-job";
import { updateJobPrice } from "./provider/update-job-price";
import { getJobDetail } from "./provider/get-job-detail";
import { planRenewals } from "./provider/renewals/plan-renewals";
import { settlePlanRenewal } from "./provider/renewals/settle-plan-renewal";
import { settleRouteRequest } from "./provider/route/settle-route-request";

// Write tools
import { updateEmailSettings } from "./provider/update-email-settings";

// Email management tools
import { manageSuppression } from "./provider/manage-suppression";
import { getEmailStats } from "./provider/get-email-stats";
import { sendReviewRequestTool } from "./provider/send-review-request";

// Memory tools
import { relayToCustomer } from "./provider/relay-to-customer";
import { relayToCrew } from "./provider/relay-to-crew";
import { recallCustomer } from "./provider/recall-customer";
import { shareEmailThreadWithProvider } from "./provider/share-email-thread-with-provider";
import { getMessagingPolicy } from "./provider/get-messaging-policy";
import { explainSuppression } from "./provider/explain-suppression";
import { proposeSettingsChange } from "./provider/propose-settings-change";
import { addMeToCustomerChat } from "./provider/add-me-to-customer-chat";
import { markCrewPaid } from "./provider/mark-crew-paid";
import { assignCrewToJob } from "./provider/assign-crew-to-job";

// Booking page setup over text (writes go through Village's signed API)
import { getBookingPageStatus } from "./provider/booking-page/get-booking-page-status";
import { updateServices } from "./provider/booking-page/update-services";
import { updateServiceArea } from "./provider/booking-page/update-service-area";
import { updatePageText } from "./provider/booking-page/update-page-text";
import { setLogo } from "./provider/booking-page/set-logo";
import { addJobPhotos } from "./provider/booking-page/add-job-photos";
import { removeJobPhotos } from "./provider/booking-page/remove-job-photos";

const PLAN_GATED_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...AUTOPAY_GATED_TOOL_NAMES,
  ...META_LEAD_ADS_GATED_TOOL_NAMES,
]);

export function composeTools(
  mode: ConversationMode,
  prefs: ProviderToolPrefs | null,
  role: ParticipantRole,
): Tool.Any[] {
  if (mode === "homeowner_dm") {
    return [
      webResearch,
      photoTriage,
      findLocalPros,
      recordTaskFact,
      recordIdentity,
      requestCallback,
      getReviewsDigest,
      checkSchedulingAvailability,
      holdCalendarSlot,
      requestQuotedTime,
      getProviderServiceMenu,
      getProviderContact,
      offerProviderEmailIntro,
      getProviderEmail,
      rescheduleCalendarInvite,
      requestScopeChange,
      respondToQuoteTool,
      lookupMyBookings,
      // Their answer to "keep your spot next season?"
      answerPlanRenewal,
      // Their answer to the plan offer after a job.
      answerPlanOffer,
      // Their answer to the weekly route's day-ahead text.
      answerRouteMove,
    ];
  }

  if (mode === "provider_dm" && role === "provider") {
    const allTools: Tool.Any[] = [
      // Read
      getTodaySchedule,
      getRoute,
      getUpcomingBookings,
      getJobDetail,
      lookupCustomer,
      getCustomerSummary,
      listRecentQuotes,
      listRecentInvoices,
      getServiceMenu,
      getBusinessSnapshot,
      getProfitBreakdown,
      getRevenueByCustomerTool,
      getStorefrontViews,
      // This month's leads funnel card.
      getLeadFunnelTool,
      // Growth: owner-only read + link/QR text to the owner's own thread.
      getGrowthCheck,
      sendBookingPageKitTool,
      // Link check: claimed yet, getting visitors, and the fresh claim link.
      // text_founder alerts Avery's cell for print, website setup and card payment setup.
      getLinkCheck,
      sendClaimLink,
      textFounderTool,
      // Billing: a one-day Stripe link for the owner's own thread (upgrade,
      // card, pay-per-task). Never composed for customers, crew or groups.
      getBillingLink,
      getCrewCosts,
      getCrewPayroll,
      getCrewRoster,
      getCrewSchedule,
      recordProviderFact,
      getInboxBriefingTool,
      listNeedsYou,
      listUnreadCustomerThreadsTool,
      getAvailability,
      // Guided to-do session (app chat)
      getTodoList,
      focusTodoItem,
      updateTodoItem,
      // Write (draft = make, do not send; preview-to-provider is inside draft_*)
      draftQuote,
      draftInvoice,
      sendQuote,
      sendInvoice,
      recordPayment,
      // Corrections edit in place; duplicates are voided.
      updateInvoice,
      voidInvoice,
      // Corrections track: quotes and expenses are fixed or taken back in place.
      updateQuote,
      withdrawQuote,
      // Ask about a lead, close it (or set it back) in chat.
      getLead,
      setLeadStatus,
      undoLeadStatus,
      // Check or fix a lead form's matches, with Undo.
      getLeadFormMatches,
      fixLeadFormMatch,
      undoLeadFormFix,
      updateExpense,
      deleteExpense,
      // Reminders whatever the bill's state; payment note.
      sendPaymentReminder,
      savePaymentNote,
      setQuoteScheduling,
      markJobStatus,
      updateJobPrice,
      updateAvailability,
      // One-off days off and vacations (owner only; preview then confirm;
      // Village blocks the dates on the booking page).
      setTimeOff,
      recordClientNote,
      addJobExpense,
      allocateExpenseAcrossJobs,
      getExpenseSummary,
      photoTriage,
      extractQuoteLineItems,
      // Customer spreadsheet import
      importCustomerSpreadsheet,
      undoImport,
      updateCustomerContact,
      // Email tools
      updateEmailSettings,
      // Jobs go on the calendar through Village, apart from
      // any customer notice.
      createJobTool,
      checkCalendarVisibility,
      sendCalendarInvite,
      rescheduleCalendarInvite,
      cancelCalendarInvite,
      // Autopay only where Village has it on for this owner's plan.
      autopayToolsEnabled(prefs) ? lockStandingPlanWithAutopay : lockStandingPlan,
      // Next season's renewals (review, then send on
      // the owner's yes) and the owner's call on replies in Needs You.
      planRenewals,
      settlePlanRenewal,
      getAutopayStatus,
      // The owner's call on a day request that didn't fit.
      settleRouteRequest,
      moveBookedJob,
      draftSeasonalOutreach,
      approveOutreach,
      // Email management tools
      manageSuppression,
      getEmailStats,
      sendReviewRequestTool,
      // Memory tools
      relayToCustomer,
      addMeToCustomerChat,
      relayToCrew,
      recallCustomer,
      shareEmailThreadWithProvider,
      getMessagingPolicy,
      explainSuppression,
      proposeSettingsChange,
      // Crew pay + staffing writes (owner only; preview then confirm; Village
      // performs the public.* write). Never composed in team_group / crew_dm,
      // so crew never see anyone's pay.
      markCrewPaid,
      assignCrewToJob,
      // Booking page setup over text
      getBookingPageStatus,
      updateServices,
      updateServiceArea,
      updatePageText,
      setLogo,
      addJobPhotos,
      removeJobPhotos,
    ];

    // No prefs loaded: the plan is unknown, so plan-gated tools stay out.
    if (!prefs) return allTools.filter((tool) => !PLAN_GATED_TOOL_NAMES.has(tool.name));

    return allTools.filter(
      (tool) =>
        // Plan-gated tools follow the gate even when they are always-on reads.
        !(PLAN_GATED_TOOL_NAMES.has(tool.name) && prefs.disabledToolNames.has(tool.name)) &&
        (ALWAYS_ON_PROVIDER_TOOLS.has(tool.name) || !prefs.disabledToolNames.has(tool.name)),
    );
  }

  // parent_dm - read-only tools scoped to the minor provider via
  // ctx.scopedToProviderProfileId. No write tools for parents.
  if (mode === "parent_dm") {
    return [
      getMinorSchedule,
      getMinorNextJob,
      getMinorEarningsSummary,
      getMinorJobHistory,
      getMinorStatus,
    ];
  }

  // customer_group is the attributed customer surface.
  // Village may look up this customer's visit, check availability (read-only
  // when the provider is in the room), propose times, and reschedule existing
  // bookings. When the sender is the provider, draft_quote / send_quote are
  // available so they can approve a quote in one tap. request_callback is
  // only for groups where the provider is not present. Never compose
  // schedule-wide reads here.
  if (mode === "customer_group") {
    const groupTools: Tool.Any[] = [
      lookupMyBookings,
      // Booking link + direct phone are safe to share with customers in the
      // group. Email-intro/direct-email stay DM-only: in a group the provider
      // is present and can respond to an email request themselves.
      getProviderContact,
      checkSchedulingAvailability,
      rescheduleCalendarInvite,
      // An instant quote customer's reply with a time: one hold per quote, and
      // only a tentative request, so it stays provider-confirmed like the rest.
      requestQuotedTime,
      requestCallback,
      requestScopeChange,
      respondToQuoteTool,
      getProviderServiceMenu,
      // Photo triage parity with homeowner_dm (broken-gate photos).
      photoTriage,
      // Deliberately omit hold_calendar_slot: the provider is in the group, so
      // Village proposes times and the provider confirms rather than silently
      // placing holds.
    ];
    // The customer's own answer to their renewal ask; the owner settles
    // replies from their Village thread, not in the group.
    if (role !== "provider") groupTools.push(answerPlanRenewal, answerPlanOffer);
    // The customer's own answer to a route day change; the owner settles
    // requests from their Village thread, not in the group.
    if (role !== "provider") groupTools.push(answerRouteMove);
    if (role === "provider") {
      // send_calendar_invite is the group's only booking-creation path, for a
      // visit that does not exist yet. Moves go through
      // reschedule_calendar_invite, which falls back to the customer's upcoming
      // booking when the thread has no invite (a dashboard job), so the group
      // needs no separate move_booked_job. send_calendar_invite refuses to book
      // a second visit unless additionalVisit is set. The attendee is resolved
      // from the group participants, not the CRM.
      groupTools.push(draftQuote, sendQuote, sendCalendarInvite);
    }
    return groupTools;
  }

  // team_group - scheduling reads plus job status for crew.
  // Crew members can mark themselves on-the-way or done.
  // Schedule tools strip job quoted totals unless crewPayVisibility is
  // own_pay_and_total (see get_today_schedule + getCrewPayVisibility). Never
  // compose revenue/margin tools (get_profit_breakdown, get_crew_costs, etc.).
  if (mode === "team_group") {
    return [
      getTodaySchedule,
      getRoute,
      getUpcomingBookings,
      getCrewRoster,
      markJobStatus,
      reportJobExecution,
    ];
  }

  // crew_dm - schedule reads + status write scoped to the member's
  // own dispatches (see mark_job_status crew resolver).
  // Same pay-visibility gate as team_group on schedule quoted amounts.
  if (mode === "crew_dm") {
    return [
      getTodaySchedule,
      getRoute,
      getUpcomingBookings,
      markJobStatus,
      reportJobExecution,
    ];
  }

  return [];
}
