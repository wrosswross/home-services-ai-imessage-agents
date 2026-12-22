// Typed customer-facing communication catalog stored as channelPolicy metadata.
// This file is also the API contract for the Village settings UI.
//
// CUSTOMER_COMMUNICATION_DEFINITIONS (8 ids) and ALWAYS_ON_COMMUNICATION_DEFINITIONS
// (3 ids) are the live Settings payload. CUSTOMER_COMMUNICATION_CATALOG is the
// full product inventory. Do not rename the 8 live ids: stored JSON keys them.

export const CUSTOMER_COMMUNICATION_CONTROL_IDS = [
  "calendarInvites",
  "appointmentConfirmations24h",
  "appointmentReminders30m",
  "statusUpdates",
  "reviewRequests",
  "receiptDelivery",
  "quoteFollowUps",
  "paymentReminders",
] as const;

export type CustomerCommunicationControlId =
  (typeof CUSTOMER_COMMUNICATION_CONTROL_IDS)[number];

export const ALWAYS_ON_COMMUNICATION_IDS = [
  "requestAcknowledgments",
  "bookingResponses",
  "scheduleChanges",
] as const;

export type AlwaysOnCommunicationId =
  (typeof ALWAYS_ON_COMMUNICATION_IDS)[number];

export const ADDITIONAL_CUSTOMER_COMMUNICATION_IDS = [
  "quoteDelivery",
  "invoiceDelivery",
  "jobCompletionReport",
  "seasonalOutreach",
  "conversationalReplies",
  "customerRelay",
  "agreementNotices",
  "planRenewals",
  "planOffers",
  "routeDayChanges",
  "approvalReceipt",
  "customerWelcome",
  "invoiceReminderManual",
  "reviewRatingBounce",
  "tcpaConfirmations",
  "conversationResetAck",
  "providerLinkDisambiguation",
  "leadQuoteNudges",
] as const;

export type AdditionalCustomerCommunicationId =
  (typeof ADDITIONAL_CUSTOMER_COMMUNICATION_IDS)[number];

export type CustomerCommunicationCatalogId =
  | CustomerCommunicationControlId
  | AlwaysOnCommunicationId
  | AdditionalCustomerCommunicationId;

export type CustomerCommunicationPolicy = Record<
  CustomerCommunicationControlId,
  boolean
>;

export type CustomerCommunicationChannel = "email" | "text";

export type CustomerCommunicationControlKind = "toggle" | "locked";

export type CustomerCommunicationGroup = "alwaysOn" | "yourCall" | "required";

export type CustomerCommunicationSchedule =
  | { kind: "booking_created"; offsetMinutes: 0 }
  | { kind: "before_start"; offsetMinutes: number }
  | { kind: "status_change"; offsetMinutes: 0 }
  | { kind: "after_completion"; offsetMinutes: number }
  | { kind: "after_paid"; offsetMinutes: number }
  | { kind: "payment_recorded"; offsetMinutes: 0 }
  | { kind: "after_document_sent"; offsetMinutes: number[] }
  | { kind: "immediate"; offsetMinutes: 0 }
  | { kind: "on_send"; offsetMinutes: 0 }
  | { kind: "on_approval"; offsetMinutes: 0 }
  | { kind: "on_inbound"; offsetMinutes: 0 }
  | { kind: "on_provider_action"; offsetMinutes: 0 };

export type CommunicationSenderRepo = "village-comms" | "village";

/** Machine-checkable pointer to the module that actually sends this type. */
export type CommunicationSender = {
  repo: CommunicationSenderRepo;
  module: string;
};

export type EmailCommunicationStorageKey =
  | "quoteDelivery"
  | "invoiceDelivery"
  | "receiptDelivery"
  | "quoteFollowUps"
  | "paymentReminders"
  | "jobCompletionReport"
  | "seasonalOutreach";

/**
 * Owner toggles stored in channelPolicy.customerCommunication beside the 8
 * live Settings ids, not shown in the Settings list yet; the owner changes
 * them in chat (propose_settings_change). Default on.
 */
export const STORED_EXTRA_COMMUNICATION_KEYS = ["leadQuoteNudges", "planOffers"] as const;
export type StoredExtraCommunicationKey = (typeof STORED_EXTRA_COMMUNICATION_KEYS)[number];

/**
 * Keys this type reads today. Do not change the reads; this is the map the
 * later key-collapse task will use.
 */
export type CommunicationStorageKey =
  | { source: "customerCommunication"; key: CustomerCommunicationControlId | StoredExtraCommunicationKey }
  | { source: "email"; key: EmailCommunicationStorageKey }
  | { source: "sms"; key: "paymentReminders" }
  | { source: "reviews"; key: "enabled" }
  | { source: "toolPolicy"; capabilityId: string }
  | { source: "ungated" };

export type CustomerCommunicationDefinition = {
  id: CustomerCommunicationCatalogId;
  label: string;
  description: string;
  timing: string;
  schedule: CustomerCommunicationSchedule;
  channels: CustomerCommunicationChannel[];
  recipient: "Customer";
  example: string;
  emailSubject?: string;
  emailBody?: string;
  defaultEnabled: boolean;
  control: CustomerCommunicationControlKind;
  group: CustomerCommunicationGroup;
  senders: readonly CommunicationSender[];
  storageKeys: readonly CommunicationStorageKey[];
};

export type WritableCustomerCommunicationDefinition =
  CustomerCommunicationDefinition & {
    id: CustomerCommunicationControlId;
  };

export type AlwaysOnCommunicationDefinition = CustomerCommunicationDefinition & {
  id: AlwaysOnCommunicationId;
};

function comms(module: string): CommunicationSender {
  return { repo: "village-comms", module };
}

function village(module: string): CommunicationSender {
  return { repo: "village", module };
}

/**
 * Transactional controls default on. Follow-up and reminder campaigns require
 * opt-in. Review requests default on: the per-job "Also request a review"
 * checkbox is the provider's real choice, so the setting must not silently
 * veto a box that is checked by default.
 */
export const DEFAULT_CUSTOMER_COMMUNICATION_POLICY: CustomerCommunicationPolicy =
  {
    calendarInvites: true,
    appointmentConfirmations24h: true,
    appointmentReminders30m: true,
    statusUpdates: true,
    reviewRequests: true,
    receiptDelivery: true,
    quoteFollowUps: false,
    paymentReminders: false,
  };

const WRITABLE_DEFINITIONS: WritableCustomerCommunicationDefinition[] = [
  {
    id: "calendarInvites",
    label: "Calendar invites",
    description: "Add confirmed visits to the customer's calendar.",
    timing: "Immediately after each confirmed schedule change",
    schedule: { kind: "booking_created", offsetMinutes: 0 },
    channels: ["email"],
    recipient: "Customer",
    example:
      "Your lawn mowing visit with Greenline Lawn Care is confirmed for Saturday, Aug 29 at 10:00 AM.",
    emailSubject: "Invitation: Lawn mowing with Greenline Lawn Care",
    emailBody:
      "Saturday, Aug 29, 10:00 to 11:00 AM. 814 Willow Creek Rd. Add this visit to Google Calendar, Apple Calendar, or Outlook.",
    defaultEnabled: true,
    control: "toggle",
    group: "yourCall",
    senders: [
      comms("src/lib/calendar/booking-invite-dispatch.ts"),
      comms("src/lib/calendar/job-calendar.ts"),
      comms("src/lib/tools/provider/send-calendar-invite.ts"),
      comms("src/lib/tools/homeowner/hold-calendar-slot.ts"),
    ],
    storageKeys: [
      { source: "customerCommunication", key: "calendarInvites" },
      // Agent invite and hold-slot send with trigger quote_delivery today.
      { source: "email", key: "quoteDelivery" },
    ],
  },
  {
    id: "appointmentConfirmations24h",
    label: "24-hour confirmation",
    description: "Confirm the visit while there is still time to adjust.",
    timing: "24 hours before the scheduled start",
    schedule: { kind: "before_start", offsetMinutes: 24 * 60 },
    channels: ["text"],
    recipient: "Customer",
    example:
      "Reminder from Greenline Lawn Care: your lawn mowing visit is tomorrow, Saturday at 10:00 AM. Reply here if anything changed.",
    defaultEnabled: true,
    control: "toggle",
    group: "yourCall",
    senders: [
      comms("src/lib/scheduling/appointment-confirmation.ts"),
      comms("src/inngest/functions/process-outbound-queue.ts"),
    ],
    storageKeys: [
      { source: "customerCommunication", key: "appointmentConfirmations24h" },
    ],
  },
  {
    id: "appointmentReminders30m",
    label: "30-minute reminder",
    description: "Give customers a final heads-up before arrival.",
    timing: "30 minutes before the scheduled start",
    schedule: { kind: "before_start", offsetMinutes: 30 },
    channels: ["text"],
    recipient: "Customer",
    example:
      "Hi Ada, Greenline Lawn Care will arrive at 814 Willow Creek Rd around 10:00 AM today for lawn mowing.",
    defaultEnabled: true,
    control: "toggle",
    group: "yourCall",
    senders: [
      village("src/lib/notifications-producers.ts"),
      comms("src/lib/delivery/deliver-customer-sms.ts"),
    ],
    storageKeys: [
      { source: "customerCommunication", key: "appointmentReminders30m" },
    ],
  },
  {
    id: "statusUpdates",
    label: "On-the-way and completion updates",
    description: "Keep customers informed as the job moves forward.",
    timing: "Immediately after each status change",
    schedule: { kind: "status_change", offsetMinutes: 0 },
    channels: ["text"],
    recipient: "Customer",
    example:
      "Andre from Greenline Lawn Care is on the way for your 10:00 AM lawn mowing visit. Estimated arrival: 9:55 AM.",
    defaultEnabled: true,
    control: "toggle",
    group: "yourCall",
    senders: [
      comms("src/inngest/functions/job-status-side-effects.ts"),
      village("src/app/api/jobs/[id]/eta/route.ts"),
      village("src/lib/notifications-producers.ts"),
      comms("src/lib/delivery/deliver-customer-sms.ts"),
    ],
    storageKeys: [{ source: "customerCommunication", key: "statusUpdates" }],
  },
  {
    id: "reviewRequests",
    label: "Review requests",
    description: "Ask for feedback after payment.",
    timing: "15 minutes after payment",
    schedule: { kind: "after_paid", offsetMinutes: 15 },
    channels: ["text", "email"],
    recipient: "Customer",
    example:
      "Thanks for choosing Greenline Lawn Care, Maya. How did we do today? Leave a quick review: village.example.com/reviews/7NV4",
    emailSubject: "How did Greenline Lawn Care do?",
    emailBody:
      "Thanks for choosing Greenline Lawn Care. Share a quick review to help other customers know what to expect.",
    defaultEnabled: true,
    control: "toggle",
    group: "yourCall",
    senders: [
      comms("src/lib/provider/send-review-request.ts"),
      comms("src/lib/tools/provider/send-review-request.ts"),
    ],
    storageKeys: [
      { source: "customerCommunication", key: "reviewRequests" },
      { source: "reviews", key: "enabled" },
    ],
  },
  {
    id: "receiptDelivery",
    label: "Payment receipts",
    description: "Automatically confirm every payment, online or offline.",
    timing: "Immediately after the payment is recorded",
    schedule: { kind: "payment_recorded", offsetMinutes: 0 },
    channels: ["text", "email"],
    recipient: "Customer",
    example:
      "Thank you from Greenline Lawn Care. We received your payment of $85.00 for Lawn mowing. village.example.com/invoices/4KB9",
    emailSubject: "Receipt from Greenline Lawn Care for $85.00",
    emailBody:
      "Thank you. We received your payment of $85.00 for lawn mowing. Paid Aug 29, 2026. Lawn mowing, $85.00. Payment method: Cash recorded by Greenline Lawn Care. View or download your receipt.",
    defaultEnabled: true,
    control: "toggle",
    group: "yourCall",
    senders: [comms("src/lib/inbox/send-document.ts")],
    storageKeys: [
      { source: "customerCommunication", key: "receiptDelivery" },
      { source: "email", key: "receiptDelivery" },
    ],
  },
  {
    id: "quoteFollowUps",
    label: "Quote follow-ups",
    description: "Follow up while a delivered quote is still waiting.",
    timing: "3, 7, and 14 days after delivery",
    schedule: {
      kind: "after_document_sent",
      offsetMinutes: [3, 7, 14].map((days) => days * 24 * 60),
    },
    channels: ["email"],
    recipient: "Customer",
    example:
      "Hi Maya, a quick reminder that your $240.00 spring cleanup quote from Greenline Lawn Care is ready. Review it here: village.example.com/q/3MS8",
    emailSubject: "Your spring cleanup quote is ready",
    emailBody:
      "A quick reminder that your $240.00 spring cleanup quote from Greenline Lawn Care is ready. Review it and reply with any questions.",
    defaultEnabled: false,
    control: "toggle",
    group: "yourCall",
    senders: [comms("src/inngest/functions/quote-follow-up.ts")],
    storageKeys: [
      { source: "customerCommunication", key: "quoteFollowUps" },
      { source: "email", key: "quoteFollowUps" },
    ],
  },
  {
    id: "paymentReminders",
    label: "Payment reminders",
    description: "Remind customers while a delivered invoice is still unpaid.",
    timing: "7, 14, and 30 days after delivery",
    schedule: {
      kind: "after_document_sent",
      offsetMinutes: [7, 14, 30].map((days) => days * 24 * 60),
    },
    channels: ["text", "email"],
    recipient: "Customer",
    example:
      "Reminder from Greenline Lawn Care: invoice #1048 for $240.00 is due Friday, Sep 4. View and pay securely: village.example.com/i/2DP6",
    emailSubject: "Invoice #1048 is due Sep 4",
    emailBody:
      "Your $240.00 invoice from Greenline Lawn Care is due Friday, Sep 4. View the invoice or pay securely online.",
    defaultEnabled: false,
    control: "toggle",
    group: "yourCall",
    senders: [comms("src/inngest/functions/payment-reminder.ts")],
    storageKeys: [
      { source: "customerCommunication", key: "paymentReminders" },
      { source: "email", key: "paymentReminders" },
      { source: "sms", key: "paymentReminders" },
    ],
  },
];

const ALWAYS_ON_DEFINITIONS: AlwaysOnCommunicationDefinition[] = [
  {
    id: "requestAcknowledgments",
    label: "Booking request received",
    description: "Customers immediately know their request reached you.",
    timing: "Immediately",
    schedule: { kind: "immediate", offsetMinutes: 0 },
    channels: ["text", "email"],
    recipient: "Customer",
    example:
      "Hi Maya, Village received your lawn mowing request for Saturday, Aug 29. Greenline Lawn Care will confirm the time shortly. View request: village.example.com/r/8KS2",
    emailSubject: "We received your lawn mowing request",
    emailBody:
      "Village received your lawn mowing request for Saturday, Aug 29. Greenline Lawn Care will confirm the time shortly.",
    defaultEnabled: true,
    control: "locked",
    group: "alwaysOn",
    senders: [
      comms("src/lib/delivery/notify-customer-booking.ts"),
      comms("src/lib/inbox/handle-booking-notify.ts"),
      // Instant quote text-back: the estimate and open times, seconds after the quiz.
      comms("src/lib/instant-quote/send-reply.ts"),
    ],
    storageKeys: [{ source: "ungated" }],
  },
  {
    id: "bookingResponses",
    label: "Booking confirmed or declined",
    description:
      "Customers immediately know whether the requested visit is set.",
    timing: "Immediately after your decision",
    schedule: { kind: "on_provider_action", offsetMinutes: 0 },
    channels: ["text", "email"],
    recipient: "Customer",
    example:
      "You're booked with Greenline Lawn Care for lawn mowing on Saturday, Aug 29 at 10:00 AM. Reply here if you need anything.",
    emailSubject: "Your lawn mowing visit is confirmed",
    emailBody:
      "Greenline Lawn Care confirmed your visit for Saturday, Aug 29 at 10:00 AM. If the request is declined, Village sends a clear decline notice instead.",
    defaultEnabled: true,
    control: "locked",
    group: "alwaysOn",
    senders: [
      comms("src/lib/delivery/notify-customer-booking.ts"),
      comms("src/lib/inbox/handle-booking-notify.ts"),
    ],
    storageKeys: [{ source: "ungated" }],
  },
  {
    id: "scheduleChanges",
    label: "Schedule change notices",
    description: "Confirmed reschedules and cancellations are never silent.",
    timing: "Immediately after the change",
    schedule: { kind: "on_provider_action", offsetMinutes: 0 },
    channels: ["text", "email"],
    recipient: "Customer",
    example:
      "Greenline Lawn Care moved your lawn mowing visit to Saturday, Aug 29 at 10:00 AM. Reply here if you need anything.",
    emailSubject: "Your lawn mowing visit was rescheduled",
    emailBody:
      "Your visit with Greenline Lawn Care is now Saturday, Aug 29 at 10:00 AM. Your calendar invite has also been updated.",
    defaultEnabled: true,
    control: "locked",
    group: "alwaysOn",
    senders: [
      comms("src/lib/delivery/notify-customer-booking.ts"),
      comms("src/inngest/functions/booking-reschedule-notify.ts"),
      comms("src/lib/calendar/booking-invite-dispatch.ts"),
      comms("src/lib/calendar/calendar-outbound.ts"),
      comms("src/lib/calendar/job-calendar.ts"),
    ],
    storageKeys: [{ source: "ungated" }],
  },
];

const ADDITIONAL_DEFINITIONS: CustomerCommunicationDefinition[] = [
  {
    id: "quoteDelivery",
    label: "Quote delivered",
    description: "Sends the quote itself.",
    timing: "When you send a quote",
    schedule: { kind: "on_send", offsetMinutes: 0 },
    channels: ["text", "email"],
    recipient: "Customer",
    example:
      "Greenline Lawn Care sent you a quote for Spring cleanup: $240.00 village.example.com/quotes/3MS8",
    emailSubject: "Quote from Greenline Lawn Care for $240.00",
    emailBody:
      "Please find your quote from Greenline Lawn Care attached ($240.00 total). View online: village.example.com/quotes/3MS8",
    defaultEnabled: true,
    control: "toggle",
    group: "yourCall",
    senders: [comms("src/lib/inbox/send-document.ts")],
    storageKeys: [
      { source: "email", key: "quoteDelivery" },
      { source: "ungated" },
    ],
  },
  {
    id: "invoiceDelivery",
    label: "Invoice delivered",
    description: "Sends the invoice itself.",
    timing: "When you send an invoice",
    schedule: { kind: "on_send", offsetMinutes: 0 },
    channels: ["text", "email"],
    recipient: "Customer",
    example:
      "Thank you for choosing Greenline Lawn Care. Here's your invoice for Spring cleanup: village.example.com/invoices/2DP6",
    emailSubject: "Invoice from Greenline Lawn Care for $240.00",
    emailBody:
      "Thank you for choosing Greenline Lawn Care. Here's your invoice for spring cleanup. Your $240.00 invoice is ready. Open the link to review the work or pay securely online.",
    defaultEnabled: true,
    control: "toggle",
    group: "yourCall",
    senders: [comms("src/lib/inbox/send-document.ts")],
    storageKeys: [
      { source: "email", key: "invoiceDelivery" },
      { source: "ungated" },
    ],
  },
  {
    id: "jobCompletionReport",
    label: "Job completion report",
    description: "A short write-up of what you did.",
    timing: "When the job is marked done",
    schedule: { kind: "after_completion", offsetMinutes: 0 },
    channels: ["email"],
    recipient: "Customer",
    example:
      "Greenline Lawn Care finished lawn mowing at 814 Willow Creek Rd. Here is a short report of the work completed today.",
    emailSubject: "Your lawn mowing visit is complete",
    emailBody:
      "We finished lawn mowing at 814 Willow Creek Rd. This note is a short report of the work completed today.",
    defaultEnabled: true,
    control: "toggle",
    group: "yourCall",
    senders: [comms("src/inngest/functions/job-status-side-effects.ts")],
    storageKeys: [{ source: "email", key: "jobCompletionReport" }],
  },
  {
    id: "seasonalOutreach",
    label: "Seasonal outreach",
    description:
      "Off until you approve it. Vinny can still draft one, and it waits for you.",
    timing: "When you approve it",
    schedule: { kind: "on_approval", offsetMinutes: 0 },
    channels: ["email"],
    recipient: "Customer",
    example:
      "Hi Maya, fall is here. Greenline Lawn Care has a leaf cleanup opening next week if you would like us to come by.",
    emailSubject: "Leaf cleanup openings next week",
    emailBody:
      "Fall is here. Greenline Lawn Care has a leaf cleanup opening next week if you would like us to come by.",
    defaultEnabled: false,
    control: "toggle",
    group: "yourCall",
    senders: [
      comms("src/lib/tools/provider/draft-seasonal-outreach.ts"),
      comms("src/inngest/functions/process-outbound-queue.ts"),
    ],
    storageKeys: [{ source: "email", key: "seasonalOutreach" }],
  },
  {
    id: "conversationalReplies",
    label: "Replies when they message you",
    description:
      "Answers when a customer texts or emails. That is the product working, not a campaign.",
    timing: "When they write in",
    schedule: { kind: "on_inbound", offsetMinutes: 0 },
    channels: ["text", "email"],
    recipient: "Customer",
    example:
      "Hi Maya, Saturday at 10:00 AM still works for lawn mowing. I will keep that time held unless you say otherwise.",
    emailSubject: "Re: Saturday lawn mowing",
    emailBody:
      "Saturday at 10:00 AM still works for lawn mowing. I will keep that time held unless you say otherwise.",
    defaultEnabled: true,
    control: "locked",
    group: "required",
    senders: [
      comms("src/inngest/functions/process-inbound.ts"),
      comms("src/inngest/functions/process-inbound-email.ts"),
    ],
    storageKeys: [{ source: "ungated" }],
  },
  {
    id: "customerRelay",
    label: "Message relay",
    description: "Forwards a note from you or Vinny to the customer.",
    timing: "When you ask Vinny to send it",
    schedule: { kind: "on_provider_action", offsetMinutes: 0 },
    channels: ["text", "email"],
    recipient: "Customer",
    example:
      "Hi Maya, Andre can start 15 minutes earlier if that is easier for you. Reply here either way.",
    emailSubject: "A note from Greenline Lawn Care",
    emailBody:
      "Andre can start 15 minutes earlier if that is easier for you. Reply here either way.",
    defaultEnabled: true,
    control: "toggle",
    group: "yourCall",
    senders: [
      comms("src/lib/tools/provider/relay-to-customer.ts"),
      comms("src/lib/delivery/dispatch-to-customer.ts"),
    ],
    storageKeys: [{ source: "toolPolicy", capabilityId: "customer_messaging" }],
  },
  {
    id: "agreementNotices",
    label: "Service agreement notices",
    description: "Texts customers about standing-plan visits.",
    timing: "Before a scheduled agreement visit",
    schedule: { kind: "before_start", offsetMinutes: 0 },
    channels: ["text"],
    recipient: "Customer",
    example:
      "Reminder from Greenline Lawn Care: your weekly lawn mowing visit is tomorrow, Saturday at 10:00 AM.",
    defaultEnabled: true,
    control: "toggle",
    group: "yourCall",
    senders: [
      comms("src/lib/delivery/deliver-agreement-notify-batch.ts"),
      comms("src/inngest/functions/agreement-visit-reminder.ts"),
    ],
    storageKeys: [{ source: "ungated" }],
  },
  {
    id: "planRenewals",
    label: "Plan renewals",
    description: "Asks seasonal plan customers whether to keep their spot next season.",
    timing: "One ask after the season ends, one reminder to those who haven't answered",
    schedule: { kind: "on_provider_action", offsetMinutes: 0 },
    channels: ["text"],
    recipient: "Customer",
    example:
      "Hi Marcus, it's Ridgeline Lawn & Wash. Your mowing every 2 weeks can start back Tue, Mar 2 at $89 a visit, up from $85. Would you like us to keep your spot? Just let us know by Feb 15.",
    defaultEnabled: true,
    control: "locked",
    group: "required",
    senders: [comms("src/lib/renewals/send-renewal-texts.ts")],
    storageKeys: [{ source: "ungated" }],
  },
  {
    // Opt in: a sales ask, so it stays off until the
    // owner turns it on. Stored beside the 8 live controls in
    // channelPolicy.customerCommunication; the live control list stays at 8.
    id: "planOffers",
    label: "Plan offers",
    description: "After a one-time job, ask if they'd like a plan.",
    timing: "A couple of hours after the job is done",
    schedule: { kind: "after_completion", offsetMinutes: 120 },
    channels: ["text"],
    recipient: "Customer",
    example:
      "Hi Sam, it's Ridgeline Lawn & Wash. Would you like us to take care of your lawn mowing every 2 weeks next season? It's $85 a visit, March to November, and you can skip anytime.",
    defaultEnabled: false,
    control: "toggle",
    group: "yourCall",
    senders: [comms("src/lib/plan-offers/send-plan-offer.ts")],
    storageKeys: [{ source: "customerCommunication", key: "planOffers" }],
  },
  {
    id: "routeDayChanges",
    label: "Plan day changes",
    description: "Tells a plan customer the day before their visit moves to the day you're on their street.",
    timing: "5 PM the day before, after you accept the week Vinny planned",
    schedule: { kind: "on_provider_action", offsetMinutes: 0 },
    channels: ["text"],
    recipient: "Customer",
    example:
      "Hi Ruth, it's Ridgeline Lawn & Wash. Starting tomorrow we'll mow on Mondays instead of Wednesdays, since we're on your street that day. Do Mondays work for you?",
    defaultEnabled: true,
    control: "locked",
    group: "required",
    senders: [
      comms("src/lib/route-moves/send-route-notices.ts"),
      comms("src/lib/tools/provider/route/settle-route-request.ts"),
    ],
    storageKeys: [{ source: "ungated" }],
  },
  {
    id: "approvalReceipt",
    label: "Present approval receipt",
    description: "Confirms when a customer approves a Present.",
    timing: "When they approve",
    schedule: { kind: "on_approval", offsetMinutes: 0 },
    channels: ["text", "email"],
    recipient: "Customer",
    example:
      "Thanks Maya. Greenline Lawn Care received your approval for the spring cleanup Present.",
    emailSubject: "We received your approval",
    emailBody:
      "Thanks. Greenline Lawn Care received your approval for the spring cleanup Present.",
    defaultEnabled: true,
    control: "toggle",
    group: "yourCall",
    senders: [
      comms("src/lib/present/deliver-approval-receipt.ts"),
      comms("src/lib/delivery/dispatch-to-customer.ts"),
    ],
    storageKeys: [{ source: "ungated" }],
  },
  {
    id: "customerWelcome",
    label: "Customer welcome",
    description: "Sends a welcome text when you add a customer.",
    timing: "When you send it",
    schedule: { kind: "on_provider_action", offsetMinutes: 0 },
    channels: ["text"],
    recipient: "Customer",
    example:
      "Hi Maya, this is Greenline Lawn Care on Village. Save this number if you would like to text us about your visits.",
    defaultEnabled: true,
    control: "toggle",
    group: "yourCall",
    senders: [
      village("src/app/api/customers/[id]/welcome/route.ts"),
      comms("src/lib/delivery/deliver-customer-sms.ts"),
    ],
    storageKeys: [{ source: "ungated" }],
  },
  {
    id: "invoiceReminderManual",
    label: "Manual invoice reminder",
    description:
      "Sends a reminder when you tap remind on an unpaid invoice.",
    timing: "When you send it",
    schedule: { kind: "on_provider_action", offsetMinutes: 0 },
    channels: ["text"],
    recipient: "Customer",
    example:
      "Reminder from Greenline Lawn Care: invoice #1048 for $240.00 is still unpaid. Pay here: village.example.com/i/2DP6",
    defaultEnabled: true,
    control: "toggle",
    group: "yourCall",
    senders: [
      village("src/app/api/invoices/[id]/reminder/route.ts"),
      comms("src/lib/delivery/deliver-customer-sms.ts"),
    ],
    storageKeys: [{ source: "ungated" }],
  },
  {
    id: "reviewRatingBounce",
    label: "Review link after a rating",
    description:
      "Replies with a review link when a customer texts a rating.",
    timing: "When they text a rating",
    schedule: { kind: "on_inbound", offsetMinutes: 0 },
    channels: ["text"],
    recipient: "Customer",
    example:
      "Thanks Maya. Tap the link to leave that review: village.example.com/reviews/7NV4",
    defaultEnabled: true,
    control: "locked",
    group: "required",
    senders: [comms("src/lib/provider/detect-review-reply.ts")],
    storageKeys: [{ source: "ungated" }],
  },
  {
    id: "tcpaConfirmations",
    label: "STOP and START confirmations",
    description:
      "Confirms when a customer opts out of or back into texts. Required by law.",
    timing: "Right after they text STOP or START",
    schedule: { kind: "on_inbound", offsetMinutes: 0 },
    channels: ["text"],
    recipient: "Customer",
    example:
      "You are unsubscribed from Village texts. Reply START if you want them again.",
    defaultEnabled: true,
    control: "locked",
    group: "required",
    senders: [comms("src/inngest/functions/process-inbound.ts")],
    storageKeys: [{ source: "ungated" }],
  },
  {
    id: "conversationResetAck",
    label: "Conversation reset confirmation",
    description:
      "Confirms when a customer asks to start the thread over.",
    timing: "When they send the reset command",
    schedule: { kind: "on_inbound", offsetMinutes: 0 },
    channels: ["text", "email"],
    recipient: "Customer",
    example: "Conversation reset. Send your next message to start fresh.",
    emailSubject: "Conversation reset",
    emailBody: "Conversation reset. Send your next message to start fresh.",
    defaultEnabled: true,
    control: "locked",
    group: "required",
    senders: [
      comms("src/inngest/functions/process-inbound.ts"),
      comms("src/inngest/functions/process-inbound-email.ts"),
    ],
    storageKeys: [{ source: "ungated" }],
  },
  {
    id: "providerLinkDisambiguation",
    label: "Which business is this?",
    description:
      "Asks which provider they meant when more than one could match.",
    timing: "When we cannot tell which business they want",
    schedule: { kind: "on_inbound", offsetMinutes: 0 },
    channels: ["text"],
    recipient: "Customer",
    example:
      "This number is used by more than one business. Reply 1 for Greenline Lawn Care or 2 for Riverside Pressure Washing.",
    defaultEnabled: true,
    control: "locked",
    group: "required",
    senders: [comms("src/inngest/functions/process-inbound.ts")],
    storageKeys: [{ source: "ungated" }],
  },
  {
    // Vinny's text nudges on a quoted lead, days 3 and 7.
    // Separate from quoteFollowUps, which is email only and off by default.
    id: "leadQuoteNudges",
    label: "Quote nudges for new leads",
    description: "Texts a new lead who hasn't answered their quote, twice at most.",
    timing: "3 and 7 days after the quote is sent",
    schedule: {
      kind: "after_document_sent",
      offsetMinutes: [3, 7].map((days) => days * 24 * 60),
    },
    channels: ["text"],
    recipient: "Customer",
    example:
      "Hi Tom, it's Ridgeline Lawn & Wash. Just checking you got the quote for the house wash and driveway. Do you have any questions about it?",
    defaultEnabled: true,
    control: "toggle",
    group: "yourCall",
    senders: [comms("src/lib/leads/lead-nudges.ts")],
    // A real owner toggle: "stop texting my leads" turns it off.
    storageKeys: [{ source: "customerCommunication", key: "leadQuoteNudges" }],
  },
];

const CATALOG_BY_ID: Record<
  CustomerCommunicationCatalogId,
  CustomerCommunicationDefinition
> = Object.fromEntries(
  [
    ...WRITABLE_DEFINITIONS,
    ...ALWAYS_ON_DEFINITIONS,
    ...ADDITIONAL_DEFINITIONS,
  ].map((entry) => [entry.id, entry]),
) as Record<CustomerCommunicationCatalogId, CustomerCommunicationDefinition>;

/** Full inventory. Stage 3 renders the matrix from this list. */
export const CUSTOMER_COMMUNICATION_CATALOG: CustomerCommunicationDefinition[] =
  [...ALWAYS_ON_DEFINITIONS, ...WRITABLE_DEFINITIONS, ...ADDITIONAL_DEFINITIONS];

/** Live Settings controls. Keep this list at the original 8 ids. */
export const CUSTOMER_COMMUNICATION_DEFINITIONS: WritableCustomerCommunicationDefinition[] =
  CUSTOMER_COMMUNICATION_CONTROL_IDS.map((id) => {
    const entry = CATALOG_BY_ID[id];
    if (!entry) throw new Error(`Missing writable catalog entry: ${id}`);
    return entry as WritableCustomerCommunicationDefinition;
  });

/** Live Settings always-on rows. Keep this list at the original 3 ids. */
export const ALWAYS_ON_COMMUNICATION_DEFINITIONS: AlwaysOnCommunicationDefinition[] =
  ALWAYS_ON_DEFINITIONS;

export const LOCKED_CUSTOMER_COMMUNICATION_IDS: CustomerCommunicationCatalogId[] =
  CUSTOMER_COMMUNICATION_CATALOG.filter((entry) => entry.control === "locked").map(
    (entry) => entry.id,
  );

export function isCustomerCommunicationControlId(
  value: string,
): value is CustomerCommunicationControlId {
  return (CUSTOMER_COMMUNICATION_CONTROL_IDS as readonly string[]).includes(
    value,
  );
}

export function isCustomerCommunicationCatalogId(
  value: string,
): value is CustomerCommunicationCatalogId {
  return value in CATALOG_BY_ID;
}

export function isLockedCustomerCommunicationId(
  value: string,
): value is CustomerCommunicationCatalogId {
  return LOCKED_CUSTOMER_COMMUNICATION_IDS.includes(
    value as CustomerCommunicationCatalogId,
  );
}

export function getCustomerCommunicationCatalogEntry(
  id: CustomerCommunicationCatalogId,
): CustomerCommunicationDefinition {
  const entry = CATALOG_BY_ID[id];
  if (!entry) throw new Error(`Missing customer communication catalog entry: ${id}`);
  return entry;
}

export type ResolvedCustomerMessage = {
  enabled: boolean;
  channels: CustomerCommunicationChannel[];
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function readBool(
  obj: Record<string, unknown> | undefined,
  key: string,
): boolean | undefined {
  const value = obj?.[key];
  return typeof value === "boolean" ? value : undefined;
}

function readCustomerCommunication(
  channelPolicy: unknown,
): Partial<CustomerCommunicationPolicy> {
  return (asRecord(asRecord(channelPolicy)?.customerCommunication) ??
    {}) as Partial<CustomerCommunicationPolicy>;
}

function readEmailObject(
  channelPolicy: unknown,
): Record<string, unknown> | undefined {
  return asRecord(asRecord(channelPolicy)?.email);
}

function readSmsObject(
  channelPolicy: unknown,
): Record<string, unknown> | undefined {
  return asRecord(asRecord(channelPolicy)?.sms);
}

function readReviewsObject(
  channelPolicy: unknown,
): Record<string, unknown> | undefined {
  return asRecord(asRecord(channelPolicy)?.reviews);
}

/** Campaign email keys fail closed. Transactional email keys fail open. */
function isStoredEmailToggleOn(
  channelPolicy: unknown,
  key: EmailCommunicationStorageKey,
): boolean {
  const value = readEmailObject(channelPolicy)?.[key];
  switch (key) {
    case "quoteFollowUps":
    case "paymentReminders":
    case "seasonalOutreach":
      return value === true;
    default:
      return value !== false;
  }
}

/**
 * Quote follow-ups are email-only. Off-wins matches today's send: Inngest
 * reads customerCommunication and sendOutboundEmail then requires
 * email.quoteFollowUps === true. Absent customerCommunication still falls
 * back to the email key so pre-typed rows keep working.
 */
function resolveQuoteFollowUpsPair(
  channelPolicy: unknown,
): ResolvedCustomerMessage {
  const cc = readBool(readCustomerCommunication(channelPolicy), "quoteFollowUps");
  const email = readBool(readEmailObject(channelPolicy), "quoteFollowUps");
  const enabled = email === true && cc !== false;
  return { enabled, channels: enabled ? ["email"] : [] };
}

/**
 * Payment reminder *message* follows customerCommunication (SMS-preserving).
 * The email.* copy is a channel gate, not a second message decision. Absent
 * customerCommunication still falls back to email or sms === true.
 */
function resolvePaymentRemindersPair(
  channelPolicy: unknown,
): ResolvedCustomerMessage {
  const cc = readBool(
    readCustomerCommunication(channelPolicy),
    "paymentReminders",
  );
  const email = readBool(readEmailObject(channelPolicy), "paymentReminders");
  const sms = readBool(readSmsObject(channelPolicy), "paymentReminders");
  const enabled = cc ?? (email === true || sms === true);
  if (!enabled) return { enabled: false, channels: [] };
  const channels: CustomerCommunicationChannel[] = ["text"];
  if (email === true) channels.push("email");
  return { enabled: true, channels };
}

/**
 * Receipts default on. Off-wins folds the email copy into the message key.
 * The only live-behavior change is CC-on + email-off: SMS receipts stop.
 * Settings has no Email receipt switch, so that split is leftover JSON.
 */
function resolveReceiptDeliveryPair(
  channelPolicy: unknown,
): ResolvedCustomerMessage {
  const cc = readBool(readCustomerCommunication(channelPolicy), "receiptDelivery");
  const email = readBool(readEmailObject(channelPolicy), "receiptDelivery");
  const enabled = email !== false && cc !== false;
  return {
    enabled,
    channels: enabled ? ["text", "email"] : [],
  };
}

/**
 * One review-requests setting. Default on; an explicit false on either the
 * message key or the legacy reviews.enabled key turns it off (off-wins), so
 * the send gate, Vinny's tool list, and Village's settings all read the same
 * answer. autoSendAfterJob is the checkbox default, never read here.
 */
function resolveReviewRequestsPair(
  channelPolicy: unknown,
): ResolvedCustomerMessage {
  const cc = readBool(readCustomerCommunication(channelPolicy), "reviewRequests");
  const reviewsEnabled = readBool(readReviewsObject(channelPolicy), "enabled");
  const enabled = cc !== false && reviewsEnabled !== false;
  return {
    enabled,
    channels: enabled ? ["text", "email"] : [],
  };
}

function resolveAdditionalMessage(
  channelPolicy: unknown,
  entry: CustomerCommunicationDefinition,
): ResolvedCustomerMessage {
  const emailKey = entry.storageKeys.find(
    (key): key is Extract<CommunicationStorageKey, { source: "email" }> =>
      key.source === "email",
  );
  const hasUngated = entry.storageKeys.some((key) => key.source === "ungated");
  const hasToolPolicy = entry.storageKeys.some(
    (key) => key.source === "toolPolicy",
  );

  if (hasToolPolicy) {
    const emailOpen = !emailKey || isStoredEmailToggleOn(channelPolicy, emailKey.key);
    const channels: CustomerCommunicationChannel[] = [];
    if (entry.channels.includes("text")) channels.push("text");
    if (entry.channels.includes("email") && emailOpen) channels.push("email");
    return {
      enabled: entry.defaultEnabled,
      channels: entry.defaultEnabled ? channels : [],
    };
  }

  if (hasUngated) {
    const emailOpen = !emailKey || isStoredEmailToggleOn(channelPolicy, emailKey.key);
    const channels: CustomerCommunicationChannel[] = [];
    if (entry.channels.includes("text")) channels.push("text");
    if (entry.channels.includes("email") && emailOpen) channels.push("email");
    return { enabled: true, channels };
  }

  if (emailKey) {
    const enabled = isStoredEmailToggleOn(channelPolicy, emailKey.key);
    return { enabled, channels: enabled ? [...entry.channels] : [] };
  }

  return {
    enabled: entry.defaultEnabled,
    channels: entry.defaultEnabled ? [...entry.channels] : [],
  };
}

/**
 * Single read path for "is this message type enabled for this tenant".
 * Optional `channel` also requires that channel to be open for the type.
 */
export function resolveCustomerMessage(
  channelPolicy: unknown,
  messageType: CustomerCommunicationCatalogId,
): ResolvedCustomerMessage {
  const entry = getCustomerCommunicationCatalogEntry(messageType);

  if (entry.control === "locked") {
    return { enabled: true, channels: [...entry.channels] };
  }

  switch (messageType) {
    case "quoteFollowUps":
      return resolveQuoteFollowUpsPair(channelPolicy);
    case "paymentReminders":
      return resolvePaymentRemindersPair(channelPolicy);
    case "receiptDelivery":
      return resolveReceiptDeliveryPair(channelPolicy);
    case "reviewRequests":
      return resolveReviewRequestsPair(channelPolicy);
    case "planOffers": {
      // Opt in: only an explicit true from the owner turns it on.
      const enabled = readBool(readCustomerCommunication(channelPolicy), "planOffers") === true;
      return { enabled, channels: enabled ? [...entry.channels] : [] };
    }
    case "leadQuoteNudges": {
      const enabled =
        readBool(asRecord(asRecord(channelPolicy)?.customerCommunication), "leadQuoteNudges") !== false;
      return { enabled, channels: enabled ? [...entry.channels] : [] };
    }
    default:
      break;
  }

  if (isCustomerCommunicationControlId(messageType)) {
    const stored = readBool(
      readCustomerCommunication(channelPolicy),
      messageType,
    );
    const enabled = stored !== false;
    return { enabled, channels: enabled ? [...entry.channels] : [] };
  }

  return resolveAdditionalMessage(channelPolicy, entry);
}

export function resolveCustomerMessageEnabled(
  channelPolicy: unknown,
  messageType: CustomerCommunicationCatalogId,
  channel?: CustomerCommunicationChannel,
): boolean {
  const resolved = resolveCustomerMessage(channelPolicy, messageType);
  if (!resolved.enabled) return false;
  if (!channel) return true;
  return resolved.channels.includes(channel);
}

/**
 * Resolve old rows without a migration. Transactional communication fails open
 * to its documented default, while campaign-style communication fails closed.
 * Overlapping pairs go through resolveCustomerMessage.
 */
export function resolveCustomerCommunicationPolicy(
  channelPolicy: unknown,
): CustomerCommunicationPolicy {
  return {
    calendarInvites: resolveCustomerMessageEnabled(
      channelPolicy,
      "calendarInvites",
    ),
    appointmentConfirmations24h: resolveCustomerMessageEnabled(
      channelPolicy,
      "appointmentConfirmations24h",
    ),
    appointmentReminders30m: resolveCustomerMessageEnabled(
      channelPolicy,
      "appointmentReminders30m",
    ),
    statusUpdates: resolveCustomerMessageEnabled(channelPolicy, "statusUpdates"),
    reviewRequests: resolveCustomerMessageEnabled(
      channelPolicy,
      "reviewRequests",
    ),
    receiptDelivery: resolveCustomerMessageEnabled(
      channelPolicy,
      "receiptDelivery",
    ),
    quoteFollowUps: resolveCustomerMessageEnabled(
      channelPolicy,
      "quoteFollowUps",
    ),
    paymentReminders: resolveCustomerMessageEnabled(
      channelPolicy,
      "paymentReminders",
    ),
  };
}

export function isCustomerCommunicationEnabled(
  channelPolicy: unknown,
  control: CustomerCommunicationControlId,
): boolean {
  return resolveCustomerMessageEnabled(channelPolicy, control);
}

/**
 * Customer-communication card write: persist the message decision and
 * dual-write overlapping email/sms/reviews.enabled keys that were actually
 * patched. reviews.autoSendAfterJob is never written here.
 */
export function applyCustomerCommunicationWrite(
  channelPolicy: Record<string, unknown>,
  writablePatch: Partial<CustomerCommunicationPolicy> & Partial<Record<StoredExtraCommunicationKey, boolean>>,
): Record<string, unknown> {
  // Extra stored toggles ride along so a write to the 8 never drops them.
  const stored = asRecord(asRecord(channelPolicy)?.customerCommunication) ?? {};
  const extras: Record<string, boolean> = {};
  for (const key of STORED_EXTRA_COMMUNICATION_KEYS) {
    const value = writablePatch[key] ?? readBool(stored, key);
    if (value !== undefined) extras[key] = value;
  }
  const nextPolicy = {
    ...resolveCustomerCommunicationPolicy(channelPolicy),
    ...writablePatch,
    ...extras,
  };
  const next: Record<string, unknown> = {
    ...channelPolicy,
    customerCommunication: nextPolicy,
  };

  if (writablePatch.quoteFollowUps !== undefined) {
    next.email = {
      ...(asRecord(next.email) ?? {}),
      quoteFollowUps: nextPolicy.quoteFollowUps,
    };
  }
  if (writablePatch.paymentReminders !== undefined) {
    next.email = {
      ...(asRecord(next.email) ?? {}),
      paymentReminders: nextPolicy.paymentReminders,
    };
    next.sms = {
      ...(asRecord(next.sms) ?? {}),
      paymentReminders: nextPolicy.paymentReminders,
    };
  }
  if (writablePatch.receiptDelivery !== undefined) {
    next.email = {
      ...(asRecord(next.email) ?? {}),
      receiptDelivery: nextPolicy.receiptDelivery,
    };
  }
  if (writablePatch.reviewRequests !== undefined) {
    next.reviews = {
      ...(asRecord(next.reviews) ?? {}),
      enabled: nextPolicy.reviewRequests,
    };
  }
  return next;
}

/**
 * Email-section / Vinny write for quote follow-ups. This pair is email-only,
 * so the message key and the email key stay aligned. Payment reminders and
 * receipts are not dual-written from this path: those email keys are channel
 * gates and must not flip SMS.
 */
export function applyQuoteFollowUpsEmailWrite(
  channelPolicy: Record<string, unknown>,
  enabled: boolean,
): Record<string, unknown> {
  return {
    ...channelPolicy,
    email: {
      ...(asRecord(channelPolicy.email) ?? {}),
      quoteFollowUps: enabled,
    },
    customerCommunication: {
      ...(asRecord(channelPolicy.customerCommunication) ?? {}),
      quoteFollowUps: enabled,
    },
  };
}

/**
 * Write the single review-requests setting. Every writer (Settings matrix,
 * email capability switch, Vinny) goes through here or
 * applyCustomerCommunicationWrite so the two stored keys never disagree.
 */
export function applyReviewRequestsWrite(
  channelPolicy: Record<string, unknown>,
  enabled: boolean,
): Record<string, unknown> {
  return {
    ...channelPolicy,
    reviews: {
      ...(asRecord(channelPolicy.reviews) ?? {}),
      enabled,
    },
    customerCommunication: {
      ...(asRecord(channelPolicy.customerCommunication) ?? {}),
      reviewRequests: enabled,
    },
  };
}

/** True when providers' review requests are on (default on). */
export function isReviewRequestsEnabled(channelPolicy: unknown): boolean {
  return resolveReviewRequestsPair(channelPolicy).enabled;
}

export type ChannelPolicyMaterializeChange = {
  path: string;
  from: unknown;
  to: unknown;
};

export type ChannelPolicyMaterializeResult = {
  next: Record<string, unknown>;
  changed: boolean;
  changes: ChannelPolicyMaterializeChange[];
};

/**
 * Persist resolved overlapping keys into customerCommunication so operators
 * can read one namespace. Off-wins pairs also copy onto email.*. Payment
 * reminder email and all reviews fields stay as stored.
 */
export function materializeResolvedChannelPolicy(
  channelPolicy: unknown,
): ChannelPolicyMaterializeResult {
  const current = asRecord(channelPolicy) ?? {};
  const resolved = resolveCustomerCommunicationPolicy(current);
  const existingCC = asRecord(current.customerCommunication) ?? {};
  const existingEmail = asRecord(current.email) ?? {};

  const nextCC: Record<string, unknown> = { ...existingCC, ...resolved };
  const nextEmail: Record<string, unknown> = {
    ...existingEmail,
    quoteFollowUps: resolved.quoteFollowUps,
    receiptDelivery: resolved.receiptDelivery,
  };

  const next: Record<string, unknown> = {
    ...current,
    customerCommunication: nextCC,
    email: nextEmail,
  };

  const changes: ChannelPolicyMaterializeChange[] = [];
  for (const id of CUSTOMER_COMMUNICATION_CONTROL_IDS) {
    if (existingCC[id] !== nextCC[id]) {
      changes.push({
        path: `customerCommunication.${id}`,
        from: existingCC[id],
        to: nextCC[id],
      });
    }
  }
  if (existingEmail.quoteFollowUps !== nextEmail.quoteFollowUps) {
    changes.push({
      path: "email.quoteFollowUps",
      from: existingEmail.quoteFollowUps,
      to: nextEmail.quoteFollowUps,
    });
  }
  if (existingEmail.receiptDelivery !== nextEmail.receiptDelivery) {
    changes.push({
      path: "email.receiptDelivery",
      from: existingEmail.receiptDelivery,
      to: nextEmail.receiptDelivery,
    });
  }

  return { next, changed: changes.length > 0, changes };
}
