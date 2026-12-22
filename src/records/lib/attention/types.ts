import { z } from "zod";

import {
  InboxQuickActionSchema,
  InboxTaskKindSchema,
  NeedsYouRecentCompletionSchema,
  NeedsYouRowSchema,
} from "@/records/lib/inbox/types";

import { AttentionActionSchema } from "./actions";

export const AttentionRankBandSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
]);
export type AttentionRankBand = z.infer<typeof AttentionRankBandSchema>;

export const ATTENTION_RANK = {
  blockedNearTerm: 0,
  explicitRequest: 1,
  financialUrgency: 2,
  age: 3,
} as const;

export const AttentionSignalSchema = z.enum([
  "customer_request",
  "crew_request",
  "delivery_failure",
  "domain",
]);
export type AttentionSignal = z.infer<typeof AttentionSignalSchema>;

export const AttentionSourceSchema = z.enum([
  "comms_task",
  "invoice",
  "quote",
  "booking",
  "reschedule",
  "crew_issue",
  "crew_dispatch",
]);
export type AttentionSource = z.infer<typeof AttentionSourceSchema>;

export const AttentionEntityKindSchema = z.enum([
  "quote",
  "invoice",
  "booking",
  "customer",
  "crew",
  "task",
]);
export type AttentionEntityKind = z.infer<typeof AttentionEntityKindSchema>;

export const AttentionFactSchema = z.object({
  key: z.string(),
  value: z.string(),
});
export type AttentionFact = z.infer<typeof AttentionFactSchema>;

export const AttentionLaneSchema = z.enum(["ready", "needs_call", "to_draft"]);
export type AttentionLane = z.infer<typeof AttentionLaneSchema>;

export const AttentionDeliverySchema = z.object({
  sms: z.boolean(),
  email: z.boolean(),
  customerEmail: z.string().nullable(),
  customerPhone: z.string().nullable(),
  smsThread: z.enum(["group", "direct"]).nullable(),
});
export type AttentionDelivery = z.infer<typeof AttentionDeliverySchema>;

/** What Vinny can do with a Needs You task in one tap, and where it applies. */
export const AttentionVinnySchema = z.object({
  quickAction: InboxQuickActionSchema,
  referencedConversationId: z.string().nullable(),
  customerActorId: z.string().nullable(),
});
export type AttentionVinny = z.infer<typeof AttentionVinnySchema>;

export const AttentionItemSchema = z.object({
  id: z.string(),
  source: AttentionSourceSchema,
  action: AttentionActionSchema,
  title: z.string(),
  preview: z.string(),
  href: z.string(),
  createdAt: z.string().datetime(),
  taskId: z.string().nullable(),
  entityKind: AttentionEntityKindSchema.nullable(),
  entityId: z.string().nullable(),
  amountCents: z.number().int().nullable(),
  reason: z.string(),
  facts: z.array(AttentionFactSchema),
  rankBand: AttentionRankBandSchema,
  lane: AttentionLaneSchema,
  focusReason: z.string(),
  delivery: AttentionDeliverySchema.nullable(),
  vinny: AttentionVinnySchema.nullable().optional(),
});
export type AttentionItem = z.infer<typeof AttentionItemSchema>;

export const AttentionUpdateSchema = z.object({
  id: z.string(),
  title: z.string(),
  completedAt: z.string().datetime(),
  kind: InboxTaskKindSchema,
  status: z.enum(["resolved", "awaiting_outcome"]),
  href: z.string().nullable(),
});
export type AttentionUpdate = z.infer<typeof AttentionUpdateSchema>;

export const AttentionResponseSchema = z.object({
  tasks: z.array(AttentionItemSchema),
  updates: z.array(AttentionUpdateSchema),
  unresolvedCount: z.number().int().nonnegative(),
  recommendedItemId: z.string().nullable(),
  recommendedAction: AttentionActionSchema.nullable(),
  reason: z.string().nullable(),
  facts: z.array(AttentionFactSchema),
  recentCompletions: z.array(NeedsYouRecentCompletionSchema),
  commsAvailable: z.boolean(),
  /**
   * Open comms items that no longer count (stale or test leads). Never in
   * `tasks`, `unresolvedCount` or badges; the Needs You list shows them
   * under "Older".
   */
  older: z.array(NeedsYouRowSchema).optional(),
});
export type AttentionResponse = z.infer<typeof AttentionResponseSchema>;

export type AttentionCandidate = {
  vinny?: AttentionVinny | null;
  id: string;
  source: AttentionSource;
  action: AttentionItem["action"];
  title: string;
  preview: string;
  href: string;
  createdAt: string;
  taskId: string | null;
  entityKind: AttentionEntityKind | null;
  entityId: string | null;
  amountCents: number | null;
  signal: AttentionSignal;
  dueAtMs: number | null;
  facts: AttentionFact[];
};

/** Window used to treat upcoming work as blocked near-term. */
export const NEAR_TERM_MS = 48 * 60 * 60 * 1000;
