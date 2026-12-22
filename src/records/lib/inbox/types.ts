// Shared inbox API contracts.
// Consumed by App Router handlers and copyable to the records side.

import { z } from "zod";

const UuidLikeSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Invalid id");

export const InboxChannelSchema = z.enum(["sms", "email"]);
export type InboxChannel = z.infer<typeof InboxChannelSchema>;

export const InboxTabSchema = z.enum(["customers", "crew"]);
export type InboxTab = z.infer<typeof InboxTabSchema>;

export const ConversationModeSchema = z.enum([
  "provider_dm",
  "homeowner_dm",
  "crew_dm",
  "parent_dm",
  "customer_group",
  "team_group",
]);
export type InboxConversationMode = z.infer<typeof ConversationModeSchema>;

export const InboxSummaryResponseSchema = z.object({
  needsYouCount: z.number().int().nonnegative(),
  customersCount: z.number().int().nonnegative(),
  crewCount: z.number().int().nonnegative(),
  unreadCustomerThreadCount: z.number().int().nonnegative(),
});
export type InboxSummaryResponse = z.infer<typeof InboxSummaryResponseSchema>;

export const InboxThreadListItemSchema = z.object({
  id: UuidLikeSchema,
  mode: ConversationModeSchema,
  channel: InboxChannelSchema,
  contactDisplayName: z.string(),
  contactSubtitle: z.string().nullable(),
  preview: z.string(),
  previewDirection: z.enum(["inbound", "outbound"]),
  updatedAt: z.string().datetime(),
  unread: z.boolean(),
  deliveryFailed: z.boolean().optional(),
  /** True when Village has gone quiet because a customer opted out of SMS. */
  smsSilenced: z.boolean().optional(),
  smsSilencedReason: z.string().nullable().optional(),
});
export type InboxThreadListItem = z.infer<typeof InboxThreadListItemSchema>;

export const InboxThreadListResponseSchema = z.object({
  items: z.array(InboxThreadListItemSchema),
  nextCursor: z.string().nullable(),
});
export type InboxThreadListResponse = z.infer<typeof InboxThreadListResponseSchema>;

// Inline document/system cards rendered in the conversation timeline.
// Sourced from comms.conversation_events and surfaced as timeline items so the
// provider sees the same inline quote/invoice/schedule/review cards the
// customer received. Mirror of the comms contract.
export const InboxThreadCardKindSchema = z.enum(["quote", "invoice", "schedule", "review"]);
export type InboxThreadCardKind = z.infer<typeof InboxThreadCardKindSchema>;

export const InboxThreadCardSchema = z.object({
  kind: InboxThreadCardKindSchema,
  status: z.string(),
  statusKind: z.enum(["pending", "success"]),
  token: z.string().nullable(),
  number: z.string().nullable(),
  title: z.string().nullable(),
  customerName: z.string().nullable(),
  address: z.string().nullable(),
  scheduledAt: z.string().nullable(),
  note: z.string().nullable(),
  includes: z.array(z.string()),
  totalCents: z.number().int().nullable(),
  publicUrl: z.string().nullable().optional(),
  pdfUrl: z.string().nullable().optional(),
  entityKind: z.enum(["quote", "invoice", "booking"]).nullable().optional(),
  entityId: z.string().nullable().optional(),
});
export type InboxThreadCard = z.infer<typeof InboxThreadCardSchema>;

export const InboxMessageDeliveryStatusSchema = z.enum([
  "queued",
  "sent",
  "delivered",
  "failed",
  "received",
]);
export type InboxMessageDeliveryStatus = z.infer<typeof InboxMessageDeliveryStatusSchema>;

export const InboxMessageItemSchema = z.object({
  id: UuidLikeSchema,
  direction: z.enum(["inbound", "outbound"]),
  body: z.string(),
  bodyPlain: z.string(),
  bodyQuoted: z.string().nullable(),
  emailSummary: z.string().nullable(),
  isBodyCollapsedByDefault: z.boolean(),
  subject: z.string().nullable(),
  channel: InboxChannelSchema,
  sentAt: z.string().datetime(),
  senderLabel: z.string(),
  attachmentCount: z.number().int().nonnegative(),
  attachments: z.array(
    z.object({
      id: UuidLikeSchema,
      filename: z.string(),
      mimeType: z.string(),
      sizeBytes: z.number().int().nonnegative(),
    }),
  ),
  toolCallsSummary: z.string().nullable(),
  card: InboxThreadCardSchema.nullable().optional(),
  deliveryStatus: InboxMessageDeliveryStatusSchema.nullable().optional(),
  errorReason: z.string().nullable().optional(),
});
export type InboxMessageItem = z.infer<typeof InboxMessageItemSchema>;

export const InboxThreadDetailResponseSchema = z.object({
  thread: z.object({
    id: UuidLikeSchema,
    mode: ConversationModeSchema,
    channel: InboxChannelSchema,
    contactActorId: UuidLikeSchema.nullable(),
    contactDisplayName: z.string(),
    contactSubtitle: z.string().nullable(),
    subject: z.string().nullable(),
    emailMeta: z
      .object({
        participantEmail: z.string().nullable(),
        ccProviderOnThread: z.boolean().nullable(),
      })
      .nullable(),
    /** True when Village has gone quiet because a customer opted out of SMS. */
    smsSilenced: z.boolean().optional(),
    smsSilencedReason: z.string().nullable().optional(),
    /** Request id only. Draft text is loaded from Village, never from the URL. */
    composerDraft: z
      .object({
        requestId: UuidLikeSchema,
        draftText: z.string(),
        status: z.string(),
      })
      .nullable()
      .optional(),
  }),
  messages: z.array(InboxMessageItemSchema),
  hasMore: z.boolean(),
  oldestCursor: z.string().nullable(),
});
export type InboxThreadDetailResponse = z.infer<typeof InboxThreadDetailResponseSchema>;

export const InboxRescheduleDraftResponseSchema = z.object({
  requestId: UuidLikeSchema,
  conversationId: UuidLikeSchema,
  draftText: z.string(),
  jobDayId: UuidLikeSchema,
  status: z.string(),
  pendingOpener: z.boolean(),
});
export type InboxRescheduleDraftResponse = z.infer<typeof InboxRescheduleDraftResponseSchema>;

export const InboxRescheduleDraftSendResponseSchema = InboxRescheduleDraftResponseSchema.extend({
  sent: z.literal(true),
  messageSid: z.string(),
});
export type InboxRescheduleDraftSendResponse = z.infer<
  typeof InboxRescheduleDraftSendResponseSchema
>;

export const InboxQuickActionSchema = z.enum([
  "on_my_way",
  "running_late",
  "reschedule",
  "send_reminder",
  "request_review",
  "confirm_pending",
  "reject_pending",
  "draft_quote",
  "draft_invoice",
  "ask_for_photos",
  "propose_times",
  "custom",
]);
export type InboxQuickAction = z.infer<typeof InboxQuickActionSchema>;

export const InboxTaskKindSchema = z.enum([
  "quote_requested",
  "callback_requested",
  "confirm_send",
  "schedule_conflict",
  "crew_attention",
  "review",
  /** A customer message the comms gateway held for the owner. */
  "held_message",
  /** A quoted lead went quiet after Vinny's two text nudges. */
  "lead_gone_quiet",
  /** The last automatic card charge for a plan visit failed. */
  "autopay_failed",
  /** A homeowner's bank opened a dispute on a card payment. */
  "payment_disputed",
  /** A connected Page stopped sending leads. */
  "lead_ads_disconnected",
  /** Village couldn't read a form's texting box (one per form). */
  "lead_ads_form_check",
  /** An invoice or payment didn't go (one per cause). */
  "quickbooks_sync",
]);
export type InboxTaskKindValue = z.infer<typeof InboxTaskKindSchema>;

export const InboxTaskStatusSchema = z.enum([
  "open",
  "processing",
  "awaiting_outcome",
  "resolved",
  "dismissed",
]);
export type InboxTaskStatusValue = z.infer<typeof InboxTaskStatusSchema>;

export const InboxProviderActionStateSchema = z.enum(["pending", "done", "failed"]);
export type InboxProviderActionState = z.infer<typeof InboxProviderActionStateSchema>;

export const InboxExternalOutcomeStateSchema = z.enum([
  "pending",
  "succeeded",
  "failed",
  "needs_decision",
]);
export type InboxExternalOutcomeState = z.infer<typeof InboxExternalOutcomeStateSchema>;

export const InboxActionReceiptEntityKindSchema = z.enum(["quote", "invoice", "booking"]);
export type InboxActionReceiptEntityKind = z.infer<typeof InboxActionReceiptEntityKindSchema>;

/**
 * Independent per-channel outcome on a typed receipt. Optional so older
 * receipts that only have top-level `channel` + `delivery` still parse.
 */
export const InboxReceiptDeliveryStatusSchema = z.enum([
  "queued",
  "sent",
  "delivered",
  "failed",
  "skipped",
  "unknown",
]);
export type InboxReceiptDeliveryStatus = z.infer<typeof InboxReceiptDeliveryStatusSchema>;

/** Stable skip/fail codes only. Never persist raw carrier or body text here. */
export const InboxReceiptDeliveryReasonCodeSchema = z.enum([
  "no_email",
  "no_email_endpoint",
  "no_phone",
  "missing_phone",
  "suppressed",
  "sms_suppressed",
  "opted_out",
  "proactive_disabled",
  "outbound_email_disabled",
  "empty_message",
  "no_channel",
  "channel_already_sent",
  "channel_unknown",
]);
export type InboxReceiptDeliveryReasonCode = z.infer<typeof InboxReceiptDeliveryReasonCodeSchema>;

export const InboxReceiptDeliverySchema = z.object({
  channel: InboxChannelSchema,
  status: InboxReceiptDeliveryStatusSchema,
  reasonCode: InboxReceiptDeliveryReasonCodeSchema.optional(),
});
export type InboxReceiptDelivery = z.infer<typeof InboxReceiptDeliverySchema>;

/** Server-confirmed provider action vs external outcome. Visible until confirmed. */
export const InboxActionReceiptSchema = z.object({
  recipient: z.string(),
  channel: InboxChannelSchema,
  amountCents: z.number().int().nullable().optional(),
  timestamp: z.string().datetime(),
  providerActionState: InboxProviderActionStateSchema,
  externalOutcomeState: InboxExternalOutcomeStateSchema,
  entityKind: InboxActionReceiptEntityKindSchema.nullable().optional(),
  entityId: z.string().nullable().optional(),
  delivery: z
    .object({
      status: z.enum(["queued", "sent", "delivered", "failed", "unknown"]),
      errorReason: z.string().nullable().optional(),
    })
    .optional(),
  deliveries: z.array(InboxReceiptDeliverySchema).optional(),
});
export type InboxActionReceipt = z.infer<typeof InboxActionReceiptSchema>;

export const NeedsYouQuickActionHintSchema = z.enum(["confirm", "choose", "review"]);
export type NeedsYouQuickActionHint = z.infer<typeof NeedsYouQuickActionHintSchema>;

/** Agent-drafted quote/invoice attached to a Needs You list or detail payload. */
export const NeedsYouDraftDocumentSchema = z
  .object({
    kind: z.enum(["quote", "invoice"]),
    id: UuidLikeSchema,
    totalCents: z.number().int().nonnegative().nullable(),
    publicUrl: z.string().nullable().optional(),
    pdfUrl: z.string().nullable().optional(),
  })
  .nullable()
  .optional();
export type NeedsYouDraftDocument = z.infer<typeof NeedsYouDraftDocumentSchema>;

export const NeedsYouRowSchema = z.object({
  id: UuidLikeSchema,
  kind: InboxTaskKindSchema,
  status: InboxTaskStatusSchema.optional(),
  title: z.string(),
  preview: z.string(),
  sentAt: z.string().datetime(),
  referencedThread: z
    .object({
      id: UuidLikeSchema,
      customerActorId: UuidLikeSchema.nullable(),
      contactDisplayName: z.string(),
      channel: InboxChannelSchema,
    })
    .nullable(),
  quickActionHint: NeedsYouQuickActionHintSchema.nullable(),
  suggestedQuickAction: InboxQuickActionSchema.nullable().optional(),
  providerThreadId: UuidLikeSchema.nullable(),
  draftDocument: NeedsYouDraftDocumentSchema,
  // comms staleness rule: stale items and test leads stay open but
  // never count. Badges, chips and Vinny leave them out; the Needs You list
  // shows them under "Older". See isOlderNeedsYouRow.
  stale: z.boolean().optional(),
  staleReason: z.enum(["older_than_14_days", "requested_time_passed"]).nullable().optional(),
  isTest: z.boolean().optional(),
  requestedStartIso: z.string().nullable().optional(),
});
export type NeedsYouRow = z.infer<typeof NeedsYouRowSchema>;

/** Stale or a test lead: open, but never counted (comms task-freshness.ts). */
export function isOlderNeedsYouRow(row: Pick<NeedsYouRow, "stale" | "isTest">): boolean {
  return row.stale === true || row.isTest === true;
}

export const NeedsYouRecentCompletionSchema = z.object({
  id: UuidLikeSchema,
  kind: InboxTaskKindSchema,
  status: z.enum(["resolved", "awaiting_outcome"]),
  title: z.string(),
  completedAt: z.string().datetime(),
});
export type NeedsYouRecentCompletion = z.infer<typeof NeedsYouRecentCompletionSchema>;

/**
 * An array that keeps the rows that parse and drops the rest. comms can ship
 * a new task kind before Village knows it; one unknown row must never blank
 * the owner's whole Needs You list.
 */
function rowsThatParse<T extends z.ZodTypeAny>(row: T) {
  return z.array(z.unknown()).transform((rows) =>
    rows.flatMap((raw) => {
      const parsed = row.safeParse(raw);
      return parsed.success ? [parsed.data as z.infer<T>] : [];
    }),
  );
}

export const NeedsYouListResponseSchema = z.object({
  items: rowsThatParse(NeedsYouRowSchema),
  recommendedItemId: UuidLikeSchema.nullable().optional(),
  recentCompletions: rowsThatParse(NeedsYouRecentCompletionSchema).optional().default([]),
});
export type NeedsYouListResponse = z.infer<typeof NeedsYouListResponseSchema>;

const AnyKindRowSchema = NeedsYouRowSchema.extend({ kind: z.string() });
const AnyKindCompletionSchema = NeedsYouRecentCompletionSchema.extend({ kind: z.string() });

/**
 * Rows NeedsYouListResponseSchema dropped for a reason other than a task kind
 * Village doesn't know yet. A new kind is expected drift (the row is skipped
 * quietly); a row that is not a task at all means the payload is broken, and
 * the caller reports comms as unavailable while keeping the rows that parsed.
 */
export function countMalformedNeedsYouRows(payload: unknown): number {
  if (!payload || typeof payload !== "object") return 0;
  const { items, recentCompletions } = payload as { items?: unknown; recentCompletions?: unknown };
  const malformed = (rows: unknown, schema: z.ZodTypeAny) =>
    Array.isArray(rows) ? rows.filter((raw) => !schema.safeParse(raw).success).length : 0;
  return malformed(items, AnyKindRowSchema) + malformed(recentCompletions, AnyKindCompletionSchema);
}

export const NeedsYouResolveActionSchema = z.enum(["resolve", "dismiss", "clear_address_review"]);
export type NeedsYouResolveAction = z.infer<typeof NeedsYouResolveActionSchema>;

export const NeedsYouResolveRequestSchema = z.object({
  action: NeedsYouResolveActionSchema,
});
export type NeedsYouResolveRequest = z.infer<typeof NeedsYouResolveRequestSchema>;

export const InboxThreadsQuerySchema = z.object({
  tab: InboxTabSchema,
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).optional().default(30),
});

export const InboxDelegateRequestSchema = z.object({
  referencedConversationId: UuidLikeSchema.optional(),
  customerActorId: UuidLikeSchema.optional(),
  quickAction: InboxQuickActionSchema.optional(),
  message: z.string().max(2000).optional(),
  providerThreadId: UuidLikeSchema.optional(),
  taskId: UuidLikeSchema.optional(),
});
export type InboxDelegateRequest = z.infer<typeof InboxDelegateRequestSchema>;

export const InboxTaskEventKindUiSchema = z.enum([
  "provider_request",
  "village_reply",
  "village_error",
  "sweeper_nudge",
  "action_receipt",
  "external_outcome",
  "delivery_failure",
]);
export type InboxTaskEventKindUi = z.infer<typeof InboxTaskEventKindUiSchema>;

export const InboxTaskEventItemSchema = z.object({
  id: UuidLikeSchema,
  kind: InboxTaskEventKindUiSchema,
  body: z.string(),
  delegateId: UuidLikeSchema.nullable(),
  createdAt: z.string().datetime(),
});
export type InboxTaskEventItem = z.infer<typeof InboxTaskEventItemSchema>;

// Derived presentation state: who the ball is with right now.
export const NeedsYouDerivedStateSchema = z.enum([
  "new",
  "village_working",
  "needs_reply",
  "village_replied",
  "village_error",
]);
export type NeedsYouDerivedState = z.infer<typeof NeedsYouDerivedStateSchema>;

export const NeedsYouDetailResponseSchema = z.object({
  task: z.object({
    id: UuidLikeSchema,
    kind: InboxTaskKindSchema,
    status: InboxTaskStatusSchema,
    title: z.string(),
    preview: z.string(),
    createdAt: z.string().datetime(),
  }),
  referencedThread: z
    .object({
      id: UuidLikeSchema,
      customerActorId: UuidLikeSchema.nullable(),
      contactDisplayName: z.string(),
      channel: InboxChannelSchema,
    })
    .nullable(),
  contextExcerpt: z
    .object({
      body: z.string(),
      sentAt: z.string().datetime(),
      senderLabel: z.string(),
      attachments: z.array(
        z.object({
          id: UuidLikeSchema,
          filename: z.string(),
          mimeType: z.string(),
          sizeBytes: z.number().int().nonnegative(),
        }),
      ),
    })
    .nullable(),
  events: z.array(InboxTaskEventItemSchema),
  derivedState: NeedsYouDerivedStateSchema,
  artifacts: z
    .object({
      pendingRelayPreview: z.string().nullable(),
      quoteCreated: z
        .object({
          total: z.string().nullable(),
          token: z.string().nullable(),
          summary: z.string().nullable(),
          publicUrl: z.string().nullable().optional(),
          pdfUrl: z.string().nullable().optional(),
        })
        .nullable(),
      invoiceCreated: z
        .object({
          total: z.string().nullable(),
          token: z.string().nullable(),
          summary: z.string().nullable(),
          publicUrl: z.string().nullable().optional(),
          pdfUrl: z.string().nullable().optional(),
        })
        .nullable()
        .optional(),
      relaySent: z.boolean().nullable(),
    })
    .nullable(),
  // Present when the task originated from a storefront booking/quote-visit
  // request (see receiveStorefrontBooking). `status` reflects the LIVE
  // public.bookings row so the pane can show up-to-date accept/decline state
  // even if it was resolved from another surface (e.g. the calendar).
  booking: z
    .object({
      id: UuidLikeSchema,
      status: z.string(),
      quoteRequested: z.boolean(),
    })
    .nullable()
    .optional(),
  // Unresolved storefront geocode: drives the Fix address CTA → CRM dossier.
  addressReview: z
    .object({
      customerId: UuidLikeSchema.nullable(),
      bookingId: UuidLikeSchema.nullable(),
      addressFreeText: z.string().nullable(),
      addressUnresolved: z.boolean(),
    })
    .nullable()
    .optional(),
  // Present when Village drafted a quote/invoice for this task; drives
  // Approve & send / Review / Discard CTAs on the Needs You detail pane.
  draftDocument: NeedsYouDraftDocumentSchema,
  receipt: InboxActionReceiptSchema.nullable().optional(),
  // A plan customer's request for another day (weekly route):
  // the two choices drawn on the item. Tapping one asks Vinny to settle it.
  routeRequest: z
    .object({
      visitId: z.string(),
      customerName: z.string(),
      allowLabel: z.string(),
      keepLabel: z.string(),
    })
    .nullable()
    .optional(),
});
export type NeedsYouDetailResponse = z.infer<typeof NeedsYouDetailResponseSchema>;

export const InboxActivityEntityKindSchema = InboxActionReceiptEntityKindSchema;
export type InboxActivityEntityKind = InboxActionReceiptEntityKind;

export const InboxActivityItemSchema = z.object({
  id: UuidLikeSchema,
  conversationId: UuidLikeSchema,
  customerActorId: UuidLikeSchema.nullable(),
  kind: z.string(),
  summary: z.string(),
  entityKind: InboxActivityEntityKindSchema.nullable(),
  entityId: z.string().nullable(),
  createdAt: z.string().datetime(),
});
export type InboxActivityItem = z.infer<typeof InboxActivityItemSchema>;

export const InboxActivityQuerySchema = z.object({
  customerActorId: UuidLikeSchema.optional(),
  entityKind: InboxActivityEntityKindSchema.optional(),
  entityId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).optional().default(30),
});
export type InboxActivityQuery = z.infer<typeof InboxActivityQuerySchema>;

export const InboxActivityResponseSchema = z.object({
  items: z.array(InboxActivityItemSchema),
});
export type InboxActivityResponse = z.infer<typeof InboxActivityResponseSchema>;

export const InboxDelegateResponseSchema = z.object({
  delegateId: UuidLikeSchema,
  status: z.literal("queued"),
});
export type InboxDelegateResponse = z.infer<typeof InboxDelegateResponseSchema>;

export const InboxAttachmentResponseSchema = z.object({
  attachment: z.object({
    id: UuidLikeSchema,
    filename: z.string(),
    mimeType: z.string(),
    sizeBytes: z.number().int().nonnegative(),
    downloadUrl: z.string().url(),
    messageId: UuidLikeSchema,
    conversationId: UuidLikeSchema,
  }),
});
export type InboxAttachmentResponse = z.infer<typeof InboxAttachmentResponseSchema>;

export const InboxThreadCcPatchSchema = z.object({
  ccProviderOnThread: z.boolean(),
});
export type InboxThreadCcPatch = z.infer<typeof InboxThreadCcPatchSchema>;

export const InboxThreadCcPatchResponseSchema = z.object({
  threadId: UuidLikeSchema,
  ccProviderOnThread: z.boolean(),
  handoffQueued: z.boolean(),
});
export type InboxThreadCcPatchResponse = z.infer<typeof InboxThreadCcPatchResponseSchema>;

export const ParticipantContactLinksResponseSchema = z.object({
  channel: InboxChannelSchema,
  participantDisplayName: z.string(),
  participantPhone: z.string().nullable(),
  participantEmail: z.string().nullable(),
  sms: z
    .object({
      villagePhone: z.string(),
      body: z.string(),
      imessageGroupUri: z.string(),
      androidGroupUri: z.string(),
    })
    .nullable(),
  email: z
    .object({
      participantEmail: z.string(),
      villageCcEmail: z.string(),
      subject: z.string(),
      body: z.string(),
      uri: z.string(),
    })
    .nullable(),
});
export type ParticipantContactLinksResponse = z.infer<typeof ParticipantContactLinksResponseSchema>;

// ── Village tab (in-app AI agent chat sessions) ────────────────────────────

export const AssistantSessionSummarySchema = z.object({
  id: UuidLikeSchema,
  subject: z.string().nullable(),
  lastMessagePreview: z.string().nullable().optional(),
  lastOutboundAt: z.string().nullable(),
  createdAt: z.string(),
  /** Last activity. Older comms deploys omit it. */
  updatedAt: z.string().optional(),
});
export type AssistantSessionSummary = z.infer<typeof AssistantSessionSummarySchema>;

export const AssistantSessionListResponseSchema = z.object({
  sessions: z.array(AssistantSessionSummarySchema),
});
export type AssistantSessionListResponse = z.infer<typeof AssistantSessionListResponseSchema>;

export const AssistantSessionCreateResponseSchema = z.object({
  id: UuidLikeSchema,
});
export type AssistantSessionCreateResponse = z.infer<typeof AssistantSessionCreateResponseSchema>;

// ── Morning briefing (Inbox Needs You "Today" block) ───────────────────────

export const InboxBriefingJobSchema = z.object({
  scheduledAt: z.string().datetime(),
  serviceName: z.string().nullable(),
  customerName: z.string(),
  address: z.string(),
  status: z.string(),
});
export type InboxBriefingJob = z.infer<typeof InboxBriefingJobSchema>;

export const InboxBriefingResponseSchema = z.object({
  todaysJobsCount: z.number().int().nonnegative(),
  todaysJobs: z.array(InboxBriefingJobSchema),
  upcomingJobsCount: z.number().int().nonnegative(),
  /** Fresh, non-test items only (comms task-freshness.ts). */
  openNeedsYouCount: z.number().int().nonnegative(),
  /** Open items that no longer count: stale or test leads. */
  staleNeedsYouCount: z.number().int().nonnegative().optional(),
  /** The newest item that counts, so a chip can name it. */
  topNeedsYou: z
    .object({
      taskId: UuidLikeSchema,
      kind: z.string(),
      customerName: z.string().nullable(),
      createdAt: z.string().datetime(),
    })
    .nullable()
    .optional(),
  unreadCustomerThreadCount: z.number().int().nonnegative(),
  suggestedPrompt: z.string(),
});
export type InboxBriefingResponse = z.infer<typeof InboxBriefingResponseSchema>;
