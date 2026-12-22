import { describe, it, expect, vi, beforeEach } from "vitest";

const FAKE_UUID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

vi.mock("node:crypto", () => ({
  default: { randomUUID: () => FAKE_UUID },
  randomUUID: () => FAKE_UUID,
}));

import {
  buildCalendarInvite,
  buildCalendarUpdate,
  buildCalendarCancel,
  icsToAttachment,
} from "@/lib/calendar/ics";

beforeEach(() => {
  vi.clearAllMocks();
});

const BASE_INVITE = {
  title: "Pressure Wash - 123 Main St",
  startIso: "2026-06-15T14:00:00Z",
  durationMinutes: 60,
  organizerEmail: "jobs@atlanta-shine.village.agentmail.to",
  attendees: ["customer@example.com"],
};

describe("buildCalendarInvite", () => {
  it("produces valid iCalendar text with METHOD:REQUEST and SEQUENCE:0", () => {
    const { ics } = buildCalendarInvite(BASE_INVITE);

    expect(ics).toContain("METHOD:REQUEST");
    expect(ics).toContain("SEQUENCE:0");
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("END:VCALENDAR");
    expect(ics).toContain("BEGIN:VEVENT");
    expect(ics).toContain("END:VEVENT");
  });

  it("includes SUMMARY, DTSTART, DTEND, ORGANIZER, ATTENDEE", () => {
    const { ics } = buildCalendarInvite(BASE_INVITE);

    expect(ics).toContain("SUMMARY:Pressure Wash - 123 Main St");
    expect(ics).toContain("DTSTART:20260615T140000Z");
    expect(ics).toContain("DTEND:20260615T150000Z");
    expect(ics).toContain("ORGANIZER;CN=Village:mailto:jobs@atlanta-shine.village.agentmail.to");
    expect(ics).toContain("ATTENDEE;RSVP=TRUE;ROLE=REQ-PARTICIPANT:mailto:customer@example.com");
  });

  it("uses provided UID when given", () => {
    const customUid = "custom-uid-123@mail.village.example.com";
    const { uid, ics } = buildCalendarInvite({ ...BASE_INVITE, uid: customUid });

    expect(uid).toBe(customUid);
    expect(ics).toContain(`UID:${customUid}`);
  });

  it("generates a UID when none is provided", () => {
    const { uid } = buildCalendarInvite(BASE_INVITE);

    expect(uid).toContain("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    expect(uid).toContain("@mail.village.example.com");
  });

  it("includes DESCRIPTION and LOCATION when provided", () => {
    const { ics } = buildCalendarInvite({
      ...BASE_INVITE,
      description: "Full house exterior wash",
      location: "123 Main St, Atlanta GA 30309",
    });

    expect(ics).toContain("DESCRIPTION:Full house exterior wash");
    expect(ics).toContain("LOCATION:123 Main St, Atlanta GA 30309");
  });
});

describe("buildCalendarUpdate", () => {
  it("uses same UID with incremented SEQUENCE", () => {
    const uid = "existing-uid@mail.village.example.com";
    const ics = buildCalendarUpdate({
      uid,
      sequence: 2,
      title: "Updated - Pressure Wash",
      startIso: "2026-06-16T10:00:00Z",
      durationMinutes: 90,
      organizerEmail: "jobs@atlanta-shine.village.agentmail.to",
      attendees: ["customer@example.com"],
    });

    expect(ics).toContain(`UID:${uid}`);
    expect(ics).toContain("SEQUENCE:2");
    expect(ics).toContain("METHOD:REQUEST");
    expect(ics).toContain("SUMMARY:Updated - Pressure Wash");
    expect(ics).toContain("DTSTART:20260616T100000Z");
    expect(ics).toContain("DTEND:20260616T113000Z");
  });
});

describe("buildCalendarCancel", () => {
  it("produces METHOD:CANCEL and STATUS:CANCELLED", () => {
    const uid = "cancel-uid@mail.village.example.com";
    const ics = buildCalendarCancel({
      uid,
      sequence: 3,
      organizerEmail: "jobs@atlanta-shine.village.agentmail.to",
      attendees: ["customer@example.com"],
    });

    expect(ics).toContain("METHOD:CANCEL");
    expect(ics).toContain("STATUS:CANCELLED");
    expect(ics).toContain(`UID:${uid}`);
    expect(ics).toContain("SEQUENCE:3");
    expect(ics).not.toContain("METHOD:REQUEST");
  });
});

describe("icsToAttachment", () => {
  it("returns base64-encoded content with text/calendar MIME type", () => {
    const sampleIcs = "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n";
    const attachment = icsToAttachment(sampleIcs);

    expect(attachment.filename).toBe("invite.ics");
    expect(attachment.contentType).toContain("text/calendar");
    expect(attachment.content).toBe(
      Buffer.from(sampleIcs, "utf-8").toString("base64"),
    );
  });

  it("uses custom filename when provided", () => {
    const attachment = icsToAttachment("BEGIN:VCALENDAR\r\n", "update.ics");
    expect(attachment.filename).toBe("update.ics");
  });
});
