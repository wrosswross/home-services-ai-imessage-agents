// Resolves provider-dashboard hrefs for inbox thread cards and assistant tool
// output. Cards without a known entity id stay non-linked (never 404).
//
// Chat cards (card contract v1, `card-payload.ts`) send references, never
// routes: `{ entity, id }` for a record and `{ screen }` for a whole screen.
// This file is the one route map for both. An entity or screen missing from the
// map means the card shows no Open link.

import type { CardEntity, CardRef, CardScreen, CardScreenRef } from "@/records/lib/inbox/card-payload";

export type InboxEntityKind = "quote" | "invoice" | "booking";

const encodeId = (id: string): string => encodeURIComponent(id.trim());

// Old messages and model output are untyped JSON; "constructor" must not hit the prototype.
const hasOwn = (obj: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key);

/**
 * Record routes. A job is a booking in Village, so both open the calendar job
 * sheet. A customer opens their dossier over the Customers list (Analytics,
 * Customers tab), which accepts a CRM customer id or a customer profile id.
 */
const CARD_ENTITY_ROUTES: Record<CardEntity, ((id: string) => string) | null> = {
  quote: (id) => `/dashboard/quotes?sheet=quote&mode=edit&id=${id}`,
  invoice: (id) => `/dashboard/invoices?sheet=invoice&mode=edit&id=${id}`,
  booking: (id) => `/dashboard/calendar?sheet=job&mode=edit&id=${id}`,
  job: (id) => `/dashboard/calendar?sheet=job&mode=edit&id=${id}`,
  customer: (id) => `/analytics?tab=customers&customer=${id}`,
};

const CARD_SCREEN_ROUTES: Record<CardScreen, string> = {
  calendar: "/dashboard/calendar",
  money: "/dashboard/money",
  quotes: "/dashboard/quotes",
  invoices: "/dashboard/invoices",
  customers: "/analytics?tab=customers",
  analytics: "/analytics",
  analytics_leads: "/analytics?tab=leads",
};

/** Dashboard href for a card's record reference, or null when it has no screen. */
export function cardRefHref(ref: Partial<CardRef> | null | undefined): string | null {
  if (!ref?.entity || !ref.id?.trim()) return null;
  if (!hasOwn(CARD_ENTITY_ROUTES, ref.entity)) return null;
  const route = CARD_ENTITY_ROUTES[ref.entity];
  return route ? route(encodeId(ref.id)) : null;
}

/** Dashboard href for a card's screen reference ("See all", "Open Money"). */
export function cardScreenHref(ref: Partial<CardScreenRef> | null | undefined): string | null {
  if (!ref?.screen || !hasOwn(CARD_SCREEN_ROUTES, ref.screen)) return null;
  return CARD_SCREEN_ROUTES[ref.screen];
}

export function resolveCardDashboardHref(
  entityKind: InboxEntityKind | null | undefined,
  entityId: string | null | undefined,
): string | null {
  if (!entityKind || !entityId?.trim()) return null;
  // Existing callers pass ids verbatim; keep that so their hrefs do not change.
  if (!hasOwn(CARD_ENTITY_ROUTES, entityKind)) return null;
  const route = CARD_ENTITY_ROUTES[entityKind];
  return route ? route(entityId) : null;
}

/** Maps thread card `kind` to entity kind when only the card kind is known. */
export function threadCardKindToEntityKind(
  kind: "quote" | "invoice" | "schedule" | "review",
): InboxEntityKind | null {
  switch (kind) {
    case "quote":
      return "quote";
    case "invoice":
      return "invoice";
    case "schedule":
      return "booking";
    default:
      return null;
  }
}
