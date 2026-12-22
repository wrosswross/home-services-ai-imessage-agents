// Maps comms.conversation_events into inline timeline cards (quote / invoice /
// schedule / review). The send path (see /api/inbox/quotes|invoices/[id]/send)
// writes the structured payload into ConversationEvent.metadata using
// `buildThreadCardMetadata`; this reader turns it back into an InboxThreadCard.
//
// We keep the mapping defensive: events written by other paths (dashboard sync,
// agent flows) may carry only a summary, so every field falls back gracefully.

import type { ConversationEventKind } from "@prisma/client";

import type { InboxThreadCard, InboxThreadCardKind } from "@/lib/inbox/types";

type EventLike = {
  kind: ConversationEventKind;
  summary: string;
  metadata: unknown;
};

type EntityKind = "quote" | "invoice" | "booking";

// Which event kinds render as which card, plus the default status label/styling.
const EVENT_CARD_MAP: Partial<
  Record<
    ConversationEventKind,
    { card: InboxThreadCardKind; status: string; statusKind: "pending" | "success" }
  >
> = {
  quote_sent: { card: "quote", status: "Quote sent", statusKind: "pending" },
  quote_accepted: { card: "quote", status: "Accepted", statusKind: "success" },
  invoice_sent: { card: "invoice", status: "Invoice sent", statusKind: "pending" },
  invoice_paid: { card: "invoice", status: "Paid", statusKind: "success" },
  booking_confirmed: { card: "schedule", status: "Confirmed", statusKind: "success" },
  booking_cancelled: { card: "schedule", status: "Cancelled", statusKind: "pending" },
  schedule_change: { card: "schedule", status: "Rescheduled", statusKind: "pending" },
};

const CARD_KIND_TO_ENTITY: Partial<Record<InboxThreadCardKind, EntityKind>> = {
  quote: "quote",
  invoice: "invoice",
  schedule: "booking",
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asInt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string" && v.length > 0);
}

function resolveEntityFromMetadata(
  cardKind: InboxThreadCardKind,
  meta: Record<string, unknown>,
  card: Record<string, unknown>,
): { entityKind: EntityKind | null; entityId: string | null } {
  const explicitKind = asString(card.entityKind) ?? asString(meta.entityKind);
  const explicitId =
    asString(card.entityId) ??
    asString(meta.entityId) ??
    asString(card.quoteId) ??
    asString(card.invoiceId) ??
    asString(card.bookingId) ??
    asString(meta.bookingId) ??
    asString(meta.quoteId) ??
    asString(meta.invoiceId);

  const entityKind =
    explicitKind === "quote" || explicitKind === "invoice" || explicitKind === "booking"
      ? explicitKind
      : CARD_KIND_TO_ENTITY[cardKind] ?? null;

  return { entityKind, entityId: explicitId };
}

/**
 * Structured payload writers should call this to shape ConversationEvent.metadata
 * so the inbox can render a rich card. All fields optional.
 */
export function buildThreadCardMetadata(input: {
  token?: string | null;
  number?: string | null;
  title?: string | null;
  customerName?: string | null;
  address?: string | null;
  scheduledAt?: string | null;
  note?: string | null;
  includes?: string[];
  totalCents?: number | null;
  publicUrl?: string | null;
  pdfUrl?: string | null;
  entityKind?: EntityKind | null;
  entityId?: string | null;
}): Record<string, unknown> {
  return {
    card: {
      token: input.token ?? null,
      number: input.number ?? null,
      title: input.title ?? null,
      customerName: input.customerName ?? null,
      address: input.address ?? null,
      scheduledAt: input.scheduledAt ?? null,
      note: input.note ?? null,
      includes: input.includes ?? [],
      totalCents: input.totalCents ?? null,
      publicUrl: input.publicUrl ?? null,
      pdfUrl: input.pdfUrl ?? null,
      entityKind: input.entityKind ?? null,
      entityId: input.entityId ?? null,
    },
  };
}

export function buildThreadCardFromEvent(event: EventLike): InboxThreadCard | null {
  const mapped = EVENT_CARD_MAP[event.kind];
  if (!mapped) return null;

  const meta = asRecord(event.metadata);
  const card = asRecord(meta.card);
  const { entityKind, entityId } = resolveEntityFromMetadata(mapped.card, meta, card);

  const statusLabel = asString(meta.statusLabel) ?? mapped.status;
  const isDraft = statusLabel.toLowerCase() === "draft";

  return {
    kind: mapped.card,
    status: statusLabel,
    statusKind: isDraft ? "pending" : mapped.statusKind,
    token: asString(card.token),
    number: asString(card.number),
    title: asString(card.title) ?? (event.summary || null),
    customerName: asString(card.customerName),
    address: asString(card.address),
    scheduledAt: asString(card.scheduledAt),
    note: asString(card.note),
    includes: asStringArray(card.includes),
    totalCents: asInt(card.totalCents),
    publicUrl: asString(card.publicUrl),
    pdfUrl: asString(card.pdfUrl),
    entityKind,
    entityId,
  };
}
