/** Coerce raw tool_use input into calendar event fields shared by invite/reschedule tools. */

import { validateStartIso } from "@/lib/scheduling/resolve-relative-date";

export const DEFAULT_CALENDAR_DURATION_MINUTES = 60;

export function normalizeAttendeeEmails(input: Record<string, unknown>): string[] {
  const raw =
    input.attendeeEmails ??
    input.attendeeEmail ??
    input.email ??
    input.customerEmail;

  if (Array.isArray(raw)) {
    return raw
      .filter((e): e is string => typeof e === "string")
      .map((e) => e.trim())
      .filter((e) => e.includes("@"));
  }

  if (typeof raw === "string" && raw.includes("@")) {
    return [raw.trim()];
  }

  return [];
}

export type NormalizedCalendarInviteInput = {
  title: string;
  startIso: string;
  durationMinutes: number;
  attendeeEmails: string[];
  location?: string;
  description?: string;
  newEvent?: boolean;
  /** True when duration was filled by the 60-minute default. */
  durationWasDefaulted: boolean;
};

export function normalizeDurationMinutes(
  input: Record<string, unknown>,
  opts: { defaultMinutes?: number } = {},
): number {
  if (typeof input.durationMinutes === "number" && Number.isFinite(input.durationMinutes)) {
    return Math.trunc(input.durationMinutes);
  }
  if (opts.defaultMinutes !== undefined) {
    return opts.defaultMinutes;
  }
  return NaN;
}

export function buildDefaultCalendarTitle(
  customerName: string | null | undefined,
  businessName: string | null | undefined,
): string {
  const name = customerName?.trim() || "Customer";
  const biz = businessName?.trim() || "Service visit";
  return `${name} <> ${biz}`;
}

export function normalizeCalendarInviteInput(
  input: Record<string, unknown>,
  anchor: Date = new Date(),
  timezone: string = "America/New_York",
): { ok: true; value: NormalizedCalendarInviteInput } | { ok: false; message: string } {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const startIso = typeof input.startIso === "string" ? input.startIso.trim() : "";
  const rawDuration = normalizeDurationMinutes(input);
  const durationWasDefaulted = !Number.isFinite(rawDuration) || rawDuration <= 0;
  const durationMinutes = durationWasDefaulted
    ? DEFAULT_CALENDAR_DURATION_MINUTES
    : rawDuration;
  const attendeeEmails = normalizeAttendeeEmails(input);
  const location =
    typeof input.location === "string" && input.location.trim()
      ? input.location.trim()
      : undefined;
  const description =
    typeof input.description === "string" && input.description.trim()
      ? input.description.trim()
      : undefined;
  const newEvent = input.newEvent === true || input.newEvent === "true";

  if (!title) {
    return { ok: false, message: "I need an event title for the calendar invite." };
  }
  if (!startIso || Number.isNaN(new Date(startIso).getTime())) {
    return {
      ok: false,
      message: "I need a valid startIso datetime (ISO 8601 with timezone) for the invite.",
    };
  }

  const rangeCheck = validateStartIso(startIso, anchor, timezone);
  if (!rangeCheck.ok) {
    return { ok: false, message: rangeCheck.message };
  }

  if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
    return {
      ok: false,
      message: "I need durationMinutes (a positive number) for the calendar invite.",
    };
  }
  // Email is optional: with no attendees we still schedule a Village booking
  // (provider calendar) and skip the .ics email invite.
  return {
    ok: true,
    value: {
      title,
      startIso,
      durationMinutes,
      attendeeEmails,
      location,
      description,
      newEvent,
      durationWasDefaulted,
    },
  };
}

export type NormalizedRescheduleInput = {
  startIso: string;
  durationMinutes?: number;
  title?: string;
  attendeeEmails?: string[];
  location?: string;
  description?: string;
};

export function normalizeRescheduleInput(
  input: Record<string, unknown>,
  anchor: Date = new Date(),
  timezone: string = "America/New_York",
): { ok: true; value: NormalizedRescheduleInput } | { ok: false; message: string } {
  const startIso = typeof input.startIso === "string" ? input.startIso.trim() : "";
  if (!startIso || Number.isNaN(new Date(startIso).getTime())) {
    return {
      ok: false,
      message: "I need a valid startIso datetime (ISO 8601 with timezone) for the reschedule.",
    };
  }

  const rangeCheck = validateStartIso(startIso, anchor, timezone);
  if (!rangeCheck.ok) {
    return { ok: false, message: rangeCheck.message };
  }

  const durationRaw = normalizeDurationMinutes(input);
  const durationMinutes = Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : undefined;

  const attendeeEmails = normalizeAttendeeEmails(input);
  const title = typeof input.title === "string" && input.title.trim() ? input.title.trim() : undefined;
  const location =
    typeof input.location === "string" && input.location.trim()
      ? input.location.trim()
      : undefined;
  const description =
    typeof input.description === "string" && input.description.trim()
      ? input.description.trim()
      : undefined;

  return {
    ok: true,
    value: {
      startIso,
      durationMinutes,
      title,
      attendeeEmails: attendeeEmails.length > 0 ? attendeeEmails : undefined,
      location,
      description,
    },
  };
}
