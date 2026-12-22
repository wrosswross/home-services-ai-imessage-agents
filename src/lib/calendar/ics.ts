// RFC 5545 calendar invite builder for the three invite lifecycle operations:
// create (METHOD:REQUEST), update (METHOD:REQUEST + incremented SEQUENCE),
// and cancel (METHOD:CANCEL). Output is plain text; no third-party ical libs.

import crypto from "node:crypto";

const DOMAIN = "mail.village.example.com";
const PRODID = "-//Village//Comms//EN";

// ─── Types ──────────────────────────────────────────────────────────────────

type InviteOpts = {
  title: string;
  startIso: string;
  durationMinutes: number;
  organizerEmail: string;
  attendees: string[];
  description?: string;
  location?: string;
  uid?: string;
};

type UpdateOpts = {
  uid: string;
  sequence: number;
  title: string;
  startIso: string;
  durationMinutes: number;
  organizerEmail: string;
  attendees: string[];
  description?: string;
  location?: string;
};

type CancelOpts = {
  uid: string;
  sequence: number;
  organizerEmail: string;
  attendees: string[];
};

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Format a Date as YYYYMMDDTHHMMSSZ (UTC) for DTSTART / DTEND / DTSTAMP. */
function toIcsUtc(date: Date): string {
  const y = date.getUTCFullYear();
  const mo = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  const h = String(date.getUTCHours()).padStart(2, "0");
  const mi = String(date.getUTCMinutes()).padStart(2, "0");
  const s = String(date.getUTCSeconds()).padStart(2, "0");
  return `${y}${mo}${d}T${h}${mi}${s}Z`;
}

/**
 * RFC 5545 content line folding: lines must not exceed 75 octets.
 * Continuation lines start with a single space character.
 */
function foldLine(line: string): string {
  const MAX = 75;
  if (Buffer.byteLength(line, "utf-8") <= MAX) return line;

  const parts: string[] = [];
  let remaining = line;

  // First line gets full 75 octets
  let chunk = "";
  for (const char of remaining) {
    if (Buffer.byteLength(chunk + char, "utf-8") > MAX) break;
    chunk += char;
  }
  parts.push(chunk);
  remaining = remaining.slice(chunk.length);

  // Continuation lines: 74 octets (75 minus the leading space)
  while (remaining.length > 0) {
    chunk = "";
    for (const char of remaining) {
      if (Buffer.byteLength(chunk + char, "utf-8") > 74) break;
      chunk += char;
    }
    parts.push(" " + chunk);
    remaining = remaining.slice(chunk.length);
  }

  return parts.join("\r\n");
}

function buildAttendeeLines(attendees: string[]): string {
  if (!Array.isArray(attendees) || attendees.length === 0) return "";
  return attendees
    .map(
      (email) =>
        foldLine(`ATTENDEE;RSVP=TRUE;ROLE=REQ-PARTICIPANT:mailto:${email}`),
    )
    .join("\r\n");
}

export function generateUid(): string {
  return `${crypto.randomUUID()}@${DOMAIN}`;
}

// ─── Builders ───────────────────────────────────────────────────────────────

export function buildCalendarInvite(opts: InviteOpts): {
  uid: string;
  ics: string;
} {
  const uid = opts.uid ?? generateUid();
  const start = new Date(opts.startIso);
  const end = new Date(start.getTime() + opts.durationMinutes * 60_000);
  const now = new Date();

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${PRODID}`,
    "METHOD:REQUEST",
    "BEGIN:VEVENT",
    foldLine(`UID:${uid}`),
    `DTSTAMP:${toIcsUtc(now)}`,
    `DTSTART:${toIcsUtc(start)}`,
    `DTEND:${toIcsUtc(end)}`,
    "SEQUENCE:0",
    foldLine(`SUMMARY:${opts.title}`),
    ...(opts.description
      ? [foldLine(`DESCRIPTION:${opts.description}`)]
      : []),
    ...(opts.location ? [foldLine(`LOCATION:${opts.location}`)] : []),
    foldLine(
      `ORGANIZER;CN=Village:mailto:${opts.organizerEmail}`,
    ),
    buildAttendeeLines(opts.attendees),
    "STATUS:CONFIRMED",
    "END:VEVENT",
    "END:VCALENDAR",
  ];

  return { uid, ics: lines.join("\r\n") + "\r\n" };
}

export function buildCalendarUpdate(opts: UpdateOpts): string {
  const start = new Date(opts.startIso);
  const end = new Date(start.getTime() + opts.durationMinutes * 60_000);
  const now = new Date();

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${PRODID}`,
    "METHOD:REQUEST",
    "BEGIN:VEVENT",
    foldLine(`UID:${opts.uid}`),
    `DTSTAMP:${toIcsUtc(now)}`,
    `DTSTART:${toIcsUtc(start)}`,
    `DTEND:${toIcsUtc(end)}`,
    `SEQUENCE:${opts.sequence}`,
    foldLine(`SUMMARY:${opts.title}`),
    ...(opts.description
      ? [foldLine(`DESCRIPTION:${opts.description}`)]
      : []),
    ...(opts.location ? [foldLine(`LOCATION:${opts.location}`)] : []),
    foldLine(
      `ORGANIZER;CN=Village:mailto:${opts.organizerEmail}`,
    ),
    buildAttendeeLines(opts.attendees),
    "STATUS:CONFIRMED",
    "END:VEVENT",
    "END:VCALENDAR",
  ];

  return lines.join("\r\n") + "\r\n";
}

export function buildCalendarCancel(opts: CancelOpts): string {
  const now = new Date();

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${PRODID}`,
    "METHOD:CANCEL",
    "BEGIN:VEVENT",
    foldLine(`UID:${opts.uid}`),
    `DTSTAMP:${toIcsUtc(now)}`,
    `SEQUENCE:${opts.sequence}`,
    foldLine(
      `ORGANIZER;CN=Village:mailto:${opts.organizerEmail}`,
    ),
    buildAttendeeLines(opts.attendees),
    "STATUS:CANCELLED",
    "END:VEVENT",
    "END:VCALENDAR",
  ];

  return lines.join("\r\n") + "\r\n";
}

/** Convert ICS text to the attachment format expected by AgentMail's send API. */
export function icsToAttachment(
  icsText: string,
  filename = "invite.ics",
): { filename: string; content: string; contentType: string } {
  return {
    filename,
    contentType: "text/calendar; method=REQUEST; charset=UTF-8",
    content: Buffer.from(icsText, "utf-8").toString("base64"),
  };
}
