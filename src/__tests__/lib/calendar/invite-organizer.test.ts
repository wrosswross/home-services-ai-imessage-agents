import { describe, it, expect, vi, beforeEach } from "vitest";

const inbox = vi.hoisted(() => vi.fn());
vi.mock("@/lib/contact-links", () => ({ getProviderEmailInbox: inbox }));

const resend = vi.hoisted(() => ({ configured: true }));
vi.mock("@/lib/channels/resend/client", () => ({
  isResendConfigured: () => resend.configured,
}));

const upsert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { emailReplyRoute: { upsert } } }));

import { resolveInviteOrganizer } from "@/lib/calendar/invite-organizer";
import { replyCodeForUid } from "@/lib/email/reply-routes";

const EVENT = {
  uid: "uid-1@mail.village.example.com",
  bookingId: "11111111-1111-1111-1111-111111111111",
  customerEmail: "Jane@Example.com",
};

beforeEach(() => {
  vi.clearAllMocks();
  resend.configured = true;
  upsert.mockResolvedValue({});
});

describe("resolveInviteOrganizer", () => {
  it("uses the provider's own inbox when they have one", async () => {
    inbox.mockResolvedValue("shine@mail.village.example.com");
    expect(await resolveInviteOrganizer("t1", EVENT)).toEqual({
      organizerEmail: "shine@mail.village.example.com",
    });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("organizes from a code derived from the event, so updates keep one organizer", async () => {
    inbox.mockResolvedValue(null);
    const first = await resolveInviteOrganizer("t1", EVENT);
    const again = await resolveInviteOrganizer("t1", EVENT);
    const code = replyCodeForUid(EVENT.uid);

    expect(first).toEqual({
      organizerEmail: `replies+${code}@mail.village.example.com`,
      replyCode: code,
    });
    expect(again).toEqual(first);
    expect(upsert.mock.calls[0]![0].create).toMatchObject({
      code,
      tenantId: "t1",
      kind: "calendar_invite",
      bookingId: EVENT.bookingId,
      icsUid: EVENT.uid,
      recipientEmail: "jane@example.com",
    });
  });

  it("returns null with neither an inbox nor Resend", async () => {
    inbox.mockResolvedValue(null);
    resend.configured = false;
    expect(await resolveInviteOrganizer("t1", EVENT)).toBeNull();
  });
});
