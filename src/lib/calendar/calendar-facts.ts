// Read/write calendar invite state in conversationContext.collectedFacts.

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

export type CalendarInviteFacts = {
  uid: string;
  sequence: number;
  title?: string;
  startIso?: string;
  durationMinutes?: number;
  attendeeEmails?: string[];
  location?: string;
  description?: string;
  bookingId?: string;
  cancelled?: boolean;
};

export function parseCalendarFacts(
  collectedFacts: Record<string, unknown> | null | undefined,
): CalendarInviteFacts | null {
  if (!collectedFacts) return null;

  const uid = collectedFacts.calendar_invite_uid;
  if (typeof uid !== "string" || !uid.trim()) return null;
  if (collectedFacts.calendar_invite_cancelled === true) return null;

  const sequence =
    typeof collectedFacts.calendar_invite_sequence === "number"
      ? collectedFacts.calendar_invite_sequence
      : 0;

  const attendeeEmails = Array.isArray(collectedFacts.calendar_invite_attendees)
    ? collectedFacts.calendar_invite_attendees.filter(
        (e): e is string => typeof e === "string" && e.includes("@"),
      )
    : undefined;

  return {
    uid,
    sequence,
    title:
      typeof collectedFacts.calendar_invite_title === "string"
        ? collectedFacts.calendar_invite_title
        : undefined,
    startIso:
      typeof collectedFacts.calendar_invite_start_iso === "string"
        ? collectedFacts.calendar_invite_start_iso
        : undefined,
    durationMinutes:
      typeof collectedFacts.calendar_invite_duration_minutes === "number"
        ? collectedFacts.calendar_invite_duration_minutes
        : undefined,
    attendeeEmails,
    location:
      typeof collectedFacts.calendar_invite_location === "string"
        ? collectedFacts.calendar_invite_location
        : undefined,
    description:
      typeof collectedFacts.calendar_invite_description === "string"
        ? collectedFacts.calendar_invite_description
        : undefined,
    bookingId:
      typeof collectedFacts.booking_id === "string"
        ? collectedFacts.booking_id
        : undefined,
  };
}

export function calendarFactsToRecord(
  facts: CalendarInviteFacts,
): Record<string, unknown> {
  return {
    calendar_invite_uid: facts.uid,
    calendar_invite_sequence: facts.sequence,
    ...(facts.title ? { calendar_invite_title: facts.title } : {}),
    ...(facts.startIso ? { calendar_invite_start_iso: facts.startIso } : {}),
    ...(facts.durationMinutes != null
      ? { calendar_invite_duration_minutes: facts.durationMinutes }
      : {}),
    ...(facts.attendeeEmails?.length
      ? { calendar_invite_attendees: facts.attendeeEmails }
      : {}),
    ...(facts.location ? { calendar_invite_location: facts.location } : {}),
    ...(facts.description ? { calendar_invite_description: facts.description } : {}),
    ...(facts.bookingId ? { booking_id: facts.bookingId } : {}),
  };
}

export function calendarCustomerKey(opts: {
  name?: string | null;
  email?: string | null;
}): string {
  const first = opts.name?.trim().split(/\s+/)[0]?.toLowerCase();
  if (first && first !== "customer") return first;
  const email = opts.email?.trim().toLowerCase();
  if (email) return email;
  return first || "unknown";
}

export function inviteMatchesCustomer(
  existing: CalendarInviteFacts,
  opts: { customerName?: string | null; emails?: readonly string[] },
): boolean {
  const first = opts.customerName?.trim().split(/\s+/)[0]?.toLowerCase();
  if (first && (existing.title ?? "").toLowerCase().includes(first)) return true;
  const attendees = new Set(
    (existing.attendeeEmails ?? []).map((email) => email.toLowerCase()),
  );
  for (const email of opts.emails ?? []) {
    if (email && attendees.has(email.trim().toLowerCase())) return true;
  }
  if (!first && (opts.emails ?? []).length === 0) return true;
  return false;
}

export function inviteCustomerLabel(existing: CalendarInviteFacts): string {
  const left = existing.title?.split("<>")[0]?.trim();
  if (left) return left;
  return (
    existing.title?.replace(/^Quote visit\s*-?\s*/i, "").split(" with ")[0]?.trim() ||
    existing.attendeeEmails?.[0]?.split("@")[0] ||
    "the customer"
  );
}

function parseInviteMapEntry(raw: unknown): CalendarInviteFacts | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.uid !== "string" || !rec.uid.trim()) return null;
  const attendeeEmails = Array.isArray(rec.attendeeEmails)
    ? rec.attendeeEmails.filter(
        (email): email is string => typeof email === "string" && email.includes("@"),
      )
    : undefined;
  return {
    uid: rec.uid,
    sequence: typeof rec.sequence === "number" ? rec.sequence : 0,
    title: typeof rec.title === "string" ? rec.title : undefined,
    startIso: typeof rec.startIso === "string" ? rec.startIso : undefined,
    durationMinutes:
      typeof rec.durationMinutes === "number" ? rec.durationMinutes : undefined,
    attendeeEmails,
    location: typeof rec.location === "string" ? rec.location : undefined,
    description: typeof rec.description === "string" ? rec.description : undefined,
    bookingId: typeof rec.bookingId === "string" ? rec.bookingId : undefined,
  };
}

export function parseCalendarInvitesByCustomer(
  collectedFacts: Record<string, unknown> | null | undefined,
): Record<string, CalendarInviteFacts> {
  const raw = collectedFacts?.calendar_invites_by_customer;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, CalendarInviteFacts> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const parsed = parseInviteMapEntry(value);
    if (parsed) out[key] = parsed;
  }
  return out;
}

/** Keep the per-customer map so two invites can coexist on one provider_dm. */
export function withCalendarInviteByCustomer(
  existingFacts: Record<string, unknown>,
  customerKey: string,
  facts: CalendarInviteFacts,
): Record<string, unknown> {
  const map = parseCalendarInvitesByCustomer(existingFacts);
  const legacy = parseCalendarFacts(existingFacts);
  if (legacy && Object.keys(map).length === 0) {
    const legacyKey = calendarCustomerKey({
      name:
        typeof existingFacts.calendar_invite_title === "string"
          ? existingFacts.calendar_invite_title
          : undefined,
      email: legacy.attendeeEmails?.[0],
    });
    if (legacyKey && legacyKey !== customerKey) {
      map[legacyKey] = legacy;
    }
  }
  map[customerKey] = facts;
  return { calendar_invites_by_customer: map };
}

export async function mergeCollectedFacts(
  conversationId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const existing = await prisma.conversationContext.findUnique({
    where: { conversationId },
    select: { collectedFacts: true },
  });

  const merged = {
    ...((existing?.collectedFacts as object) ?? {}),
    ...patch,
  } as Prisma.InputJsonValue;

  await prisma.conversationContext.upsert({
    where: { conversationId },
    create: { conversationId, collectedFacts: merged },
    update: { collectedFacts: merged },
  });
}

export async function loadCollectedFacts(
  conversationId: string,
): Promise<Record<string, unknown>> {
  const row = await prisma.conversationContext.findUnique({
    where: { conversationId },
    select: { collectedFacts: true },
  });
  return (row?.collectedFacts as Record<string, unknown>) ?? {};
}
