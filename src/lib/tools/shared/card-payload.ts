// Card contract v1 for Ask Village chat.
//
// This file is byte-identical in two repos:
//   village        src/lib/inbox/card-payload.ts
//   The messaging side  src/lib/tools/shared/card-payload.ts
// Change both together, then update the hash in both card-payload hash tests.
// It may import only `zod`, so it compiles unchanged on both sides.
//
// Rules the shapes encode:
// - Every card carries `v: 1` and a `kind`. An unknown kind or a newer `v`
//   parses as "no card", and the chat shows the text answer only.
// - Cards are read-only. Links are references (`{ entity, id }` or
//   `{ screen }`); village builds the URLs. Producers never send routes.
// - At most two actions: Open (from the reference) and one quick reply.

import { z } from "zod";

export const CARD_PAYLOAD_VERSION = 1;

/** Records a card can open. village maps each to a screen; unknown means no link. */
export const CardEntitySchema = z.enum(["quote", "invoice", "booking", "job", "customer"]);

/** A record to open. */
export const CardRefSchema = z.object({
  entity: CardEntitySchema,
  id: z.string().min(1),
});

/** Whole screens a card can open ("See all", "Open Money"). */
export const CardScreenSchema = z.enum([
  "calendar",
  "money",
  "quotes",
  "invoices",
  "customers",
  "analytics",
  "analytics_leads",
]);

export const CardScreenRefSchema = z.object({
  screen: CardScreenSchema,
});

/** The one quick reply a card may offer. Tapping it sends `prompt` as the owner's message. */
export const CardQuickReplySchema = z.object({
  label: z.string().min(1).max(40),
  prompt: z.string().min(1),
});

/**
 * How a status or value reads. The app shows it as colored text, never a pill:
 * positive green, negative red, neutral muted, strong ink and bold.
 */
export const CardToneSchema = z.enum(["positive", "negative", "neutral", "strong"]);

export const CardFactSchema = z.object({
  label: z.string().min(1),
  value: z.string().min(1),
  tone: CardToneSchema.optional(),
});

/** One customer, job, booking, quote or invoice. */
export const RecordCardSchema = z.object({
  v: z.literal(1),
  kind: z.literal("record"),
  entity: CardEntitySchema,
  /** Omitted when the record has no id yet; the card then has no Open link. */
  id: z.string().min(1).optional(),
  title: z.string().min(1),
  /** One line under the title, e.g. "9 Pine Ct, customer since March". */
  subtitle: z.string().min(1).optional(),
  number: z.string().min(1).optional(),
  customerName: z.string().min(1).optional(),
  /** Display label, e.g. "Draft", "Sent", "Paid". */
  status: z.string().min(1).optional(),
  statusTone: CardToneSchema.optional(),
  amountCents: z.number().int().optional(),
  facts: z.array(CardFactSchema).max(4).optional(),
  /** One saved note line, shown as written. */
  note: z.string().min(1).optional(),
  /** Customer-facing document page (public quote or invoice), not a dashboard route. */
  publicUrl: z.string().min(1).nullable().optional(),
  pdfUrl: z.string().min(1).nullable().optional(),
  quickReply: CardQuickReplySchema.optional(),
});

export const ListRowSchema = z.object({
  ref: CardRefSchema.optional(),
  title: z.string().min(1),
  subtitle: z.string().min(1).optional(),
  /** Short reason or state on the right, e.g. "No visit in 7 weeks", "Paid". */
  status: z.string().min(1).optional(),
  statusTone: CardToneSchema.optional(),
  amountCents: z.number().int().optional(),
});

/** Rows of one entity type. The app shows 5 rows, then "See all". */
export const ListCardSchema = z.object({
  v: z.literal(1),
  kind: z.literal("list"),
  entity: CardEntitySchema,
  title: z.string().min(1),
  /** One line under the title, e.g. "Worth a check-in". */
  subtitle: z.string().min(1).optional(),
  rows: z.array(ListRowSchema),
  /** All matching rows, which can be more than `rows.length`. */
  totalCount: z.number().int().nonnegative(),
  seeAll: CardScreenRefSchema.optional(),
  /** The card's Open action, e.g. "Open Customers". */
  open: CardScreenRefSchema.optional(),
  quickReply: CardQuickReplySchema.optional(),
});

export const CardUnitSchema = z.enum(["cents", "count", "percent"]);

/** One number for a period, with an optional comparison ("vs last month"). */
export const MetricCardSchema = z.object({
  v: z.literal(1),
  kind: z.literal("metric"),
  label: z.string().min(1),
  periodLabel: z.string().min(1),
  value: z.number(),
  unit: CardUnitSchema,
  comparison: z
    .object({
      value: z.number(),
      periodLabel: z.string().min(1),
    })
    .optional(),
  /** Totals per period in `unit`, oldest first (e.g. 8 weekly revenue totals). */
  trend: z
    .object({
      values: z.array(z.number()).min(2).max(24),
      /** What the line shows, read aloud by screen readers. */
      label: z.string().min(1),
    })
    .optional(),
  /** Up to three supporting numbers under the trend, e.g. Owed and Jobs done. */
  facts: z.array(CardFactSchema).max(3).optional(),
  open: CardScreenRefSchema.optional(),
  quickReply: CardQuickReplySchema.optional(),
});

export const MoneyBucketSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  amountCents: z.number().int(),
  count: z.number().int().nonnegative().optional(),
});

/** Owed and paid, in a few buckets. */
export const MoneyCardSchema = z.object({
  v: z.literal(1),
  kind: z.literal("money"),
  title: z.string().min(1),
  periodLabel: z.string().min(1).optional(),
  buckets: z.array(MoneyBucketSchema).min(1).max(4),
  open: CardScreenRefSchema.optional(),
  quickReply: CardQuickReplySchema.optional(),
});

export const DayStopSchema = z.object({
  ref: CardRefSchema.optional(),
  title: z.string().min(1),
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }).optional(),
  /** What the job is, e.g. "Mow and edge". */
  service: z.string().min(1).optional(),
  addressLine: z.string().min(1).optional(),
  /** e.g. "Done, paid" or "Up next, 12 min away". */
  status: z.string().min(1).optional(),
  statusTone: CardToneSchema.optional(),
  /** The next unfinished stop: "Directions to next" opens maps to it. */
  next: z.boolean().optional(),
  /** Full address for maps (street, city, state, zip). The app builds the link. */
  directionsAddress: z.string().min(1).optional(),
});

/** A day's stops in order. Times render in `timeZone` (the provider's zone). */
export const DayCardSchema = z.object({
  v: z.literal(1),
  kind: z.literal("day"),
  dateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dateLabel: z.string().min(1),
  timeZone: z.string().min(1),
  stops: z.array(DayStopSchema),
  /** The day's booked total, shown beside the title. */
  totalCents: z.number().int().optional(),
  open: CardScreenRefSchema.optional(),
  quickReply: CardQuickReplySchema.optional(),
});

export const ChartSeriesSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  /** CSS custom property name, e.g. "--analytics-series-1". */
  colorToken: z.string().optional(),
  /** Values parallel to `categories` (cents, counts, or percent x 100 for "percent"). */
  values: z.array(z.number()),
});

export const ChartCardSchema = z.object({
  v: z.literal(1),
  kind: z.literal("chart"),
  chartType: z.enum(["column", "stacked_column", "pie"]),
  title: z.string().min(1),
  subtitle: z.string().optional(),
  unit: CardUnitSchema.optional(),
  categories: z.array(z.string()),
  series: z.array(ChartSeriesSchema).min(1),
});

export const FunnelSourceSchema = z.object({
  /** Display label, e.g. "Instant quote". */
  label: z.string().min(1),
  leads: z.number().int().nonnegative(),
  booked: z.number().int().nonnegative(),
  /** Declined and unresponsive. Still open is what is left of `leads`. */
  closed: z.number().int().nonnegative(),
});

/**
 * Leads for a period: booked of all leads, the book rate, and per source
 * booked, closed and still open. Not a lead is never counted.
 */
export const FunnelCardSchema = z.object({
  v: z.literal(1),
  kind: z.literal("funnel"),
  label: z.string().min(1),
  periodLabel: z.string().min(1),
  leads: z.number().int().nonnegative(),
  booked: z.number().int().nonnegative(),
  bookRatePercent: z.number().int().min(0).max(100).nullable(),
  /** At most five, like a list card's rows; the rest live on Analytics. */
  sources: z.array(FunnelSourceSchema).max(5),
  /** One plain line on what the numbers say. */
  summary: z.string().min(1).optional(),
  open: CardScreenRefSchema.optional(),
  quickReply: CardQuickReplySchema.optional(),
});

export const TodoItemSchema = z.object({
  key: z.string().min(1),
  title: z.string().min(1),
  source: z.enum(["job", "needs_you", "invoice", "quote", "thread"]),
  status: z.enum(["open", "done", "deferred", "dismissed"]),
  amountCents: z.number().int().nullable(),
});

/** Today's to-do list. The app pins the latest one above the thread. */
export const TodoListCardSchema = z.object({
  v: z.literal(1),
  kind: z.literal("todo_list"),
  dateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dateLabel: z.string().min(1),
  items: z.array(TodoItemSchema),
});

export const TodoExitSchema = z.object({
  kind: z.enum(["defer", "dismiss"]),
  /** Chip label, worded for the item ("Dana already paid"). */
  label: z.string().min(1),
  /** Text the app sends as the provider's reply when the chip is tapped. */
  prompt: z.string().min(1),
});

/** The to-do item Vinny is working on now, with one defer and one dismiss exit. */
export const TodoFocusCardSchema = z.object({
  v: z.literal(1),
  kind: z.literal("todo_focus"),
  item: TodoItemSchema.extend({
    detail: z.string().min(1),
  }),
  exits: z.array(TodoExitSchema).length(2),
});

export const RenewalRowSchema = z.object({
  /** Plan type, e.g. "Every 2 weeks". */
  title: z.string().min(1),
  count: z.number().int().nonnegative(),
  oldPriceCents: z.number().int().nonnegative(),
  newPriceCents: z.number().int().nonnegative(),
});

/** The owner's renewal choices. village opens its review sheet with them. */
export const RenewalReviewSchema = z.object({
  priceMode: z.enum(["keep", "raise", "set"]),
  raisePercent: z.number().optional(),
  /** Plan type key to new price, for "Set each". */
  prices: z.array(z.object({ key: z.string().min(1), cents: z.number().int() })).optional(),
  /** Plans the owner (or Vinny on their word) left out, with why. */
  holds: z
    .array(z.object({ agreementId: z.string().min(1), reason: z.enum(["selling", "owner"]) }))
    .optional(),
});

/** Next season's plan renewals before the asks go out. Open is "Review texts". */
export const RenewalCardSchema = z.object({
  v: z.literal(1),
  kind: z.literal("renewal"),
  /** e.g. "2027 renewals". */
  title: z.string().min(1),
  planCount: z.number().int().nonnegative(),
  /** Expected next season from the plans being asked, at the new prices. */
  totalCents: z.number().int().optional(),
  rows: z.array(RenewalRowSchema).max(6),
  /** One line in Vinny's words, e.g. who was left out and the question. */
  note: z.string().min(1).optional(),
  review: RenewalReviewSchema,
  quickReply: CardQuickReplySchema.optional(),
});

export const CardPayloadSchema = z
  .discriminatedUnion("kind", [
    RecordCardSchema,
    ListCardSchema,
    MetricCardSchema,
    MoneyCardSchema,
    DayCardSchema,
    ChartCardSchema,
    FunnelCardSchema,
    TodoListCardSchema,
    TodoFocusCardSchema,
    RenewalCardSchema,
  ])
  .superRefine((card, ctx) => {
    if (card.kind === "chart") {
      if (card.categories.length === 0) {
        ctx.addIssue({ code: "custom", message: "chart needs at least one category" });
      }
      if (card.series.some((s) => s.values.length !== card.categories.length)) {
        ctx.addIssue({ code: "custom", message: "chart series must match categories" });
      }
    }
    if (card.kind === "funnel") {
      if (card.booked > card.leads) {
        ctx.addIssue({ code: "custom", message: "funnel booked is above leads" });
      }
      if (card.sources.some((s) => s.booked + s.closed > s.leads)) {
        ctx.addIssue({
          code: "custom",
          message: "funnel source booked and closed are above leads",
        });
      }
    }
    if (card.kind === "list" && card.totalCount < card.rows.length) {
      ctx.addIssue({ code: "custom", message: "list totalCount is below rows.length" });
    }
    if (card.kind === "todo_focus" && new Set(card.exits.map((e) => e.kind)).size !== 2) {
      ctx.addIssue({ code: "custom", message: "todo_focus needs one defer and one dismiss exit" });
    }
  });

export type CardEntity = z.infer<typeof CardEntitySchema>;
export type CardTone = z.infer<typeof CardToneSchema>;
export type CardFact = z.infer<typeof CardFactSchema>;
export type CardRef = z.infer<typeof CardRefSchema>;
export type CardScreen = z.infer<typeof CardScreenSchema>;
export type CardScreenRef = z.infer<typeof CardScreenRefSchema>;
export type CardQuickReply = z.infer<typeof CardQuickReplySchema>;
export type RecordCard = z.infer<typeof RecordCardSchema>;
export type ListCard = z.infer<typeof ListCardSchema>;
export type MetricCard = z.infer<typeof MetricCardSchema>;
export type MoneyCard = z.infer<typeof MoneyCardSchema>;
export type DayCard = z.infer<typeof DayCardSchema>;
export type ChartCard = z.infer<typeof ChartCardSchema>;
export type FunnelSource = z.infer<typeof FunnelSourceSchema>;
export type FunnelCard = z.infer<typeof FunnelCardSchema>;
export type TodoItem = z.infer<typeof TodoItemSchema>;
export type TodoListCard = z.infer<typeof TodoListCardSchema>;
export type TodoExit = z.infer<typeof TodoExitSchema>;
export type TodoFocusCard = z.infer<typeof TodoFocusCardSchema>;
export type RenewalCard = z.infer<typeof RenewalCardSchema>;
export type RenewalReview = z.infer<typeof RenewalReviewSchema>;
export type CardPayload = z.infer<typeof CardPayloadSchema>;
export type CardKind = CardPayload["kind"];
export type CardOf<K extends CardKind> = Extract<CardPayload, { kind: K }>;

export const CARD_KINDS: readonly CardKind[] = [
  "record",
  "list",
  "metric",
  "money",
  "day",
  "chart",
  "funnel",
  "todo_list",
  "todo_focus",
  "renewal",
];

/** Parse a v1 card. Anything else (legacy shape, unknown kind, newer version) is null. */
export function parseCardPayload(value: unknown): CardPayload | null {
  const parsed = CardPayloadSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
