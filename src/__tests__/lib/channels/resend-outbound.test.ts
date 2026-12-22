// A provider with no AgentMail inbox sends through Resend from the shared
// Village sender, with replies routed back by code through replies@.

import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({
  prefsFindUnique: vi.fn(),
  endpointFindFirst: vi.fn(),
  suppressionFindUnique: vi.fn(),
  ledgerCreate: vi.fn(),
  routeUpsert: vi.fn(),
  actorFindFirst: vi.fn(),
  queryRaw: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    providerPreferences: { findUnique: db.prefsFindUnique, create: vi.fn(), update: vi.fn() },
    channelEndpoint: { findFirst: db.endpointFindFirst },
    suppression: { findUnique: db.suppressionFindUnique, findFirst: vi.fn() },
    customerCommunicationOverride: { findUnique: vi.fn().mockResolvedValue(null) },
    transportLedger: { create: db.ledgerCreate, count: vi.fn().mockResolvedValue(0) },
    outboundQueueItem: { create: vi.fn() },
    emailReplyRoute: { upsert: db.routeUpsert },
    actor: { findFirst: db.actorFindFirst },
    $queryRaw: db.queryRaw,
  },
}));

const resend = vi.hoisted(() => ({ configured: true, send: vi.fn() }));
vi.mock("@/lib/channels/resend/client", () => ({
  isResendConfigured: () => resend.configured,
  resendSendEmail: resend.send,
}));

const agentmailSend = vi.hoisted(() => vi.fn());
vi.mock("@/lib/channels/agentmail/client", () => ({
  agentmailSendMessage: agentmailSend,
}));

vi.mock("@/lib/channels/agentmail/format-html", () => ({
  buildSignatureBlock: vi.fn(() => "<p>sig</p>"),
  buildSignatureText: vi.fn(() => "\nsig"),
  formatReplyHtml: vi.fn((text: string, sig: string) => `<p>${text}</p>${sig}`),
  formatReplyText: vi.fn((text: string, sig: string) => `${text}${sig}`),
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { sendOutboundEmail } from "@/lib/channels/agentmail/outbound";

const PREFS = {
  proactiveEnabled: true,
  channelPolicy: { email: { outboundEnabled: true, quoteDelivery: true } },
  quietHoursStart: null,
  quietHoursEnd: null,
  quietHoursTimezone: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  resend.configured = true;
  db.prefsFindUnique.mockResolvedValue(PREFS);
  db.endpointFindFirst.mockResolvedValue(null); // no AgentMail inbox
  db.suppressionFindUnique.mockResolvedValue(null);
  db.ledgerCreate.mockResolvedValue({});
  db.routeUpsert.mockResolvedValue({});
  db.actorFindFirst.mockResolvedValue({ id: "prov", email: "owner@shine.example.com" });
  db.queryRaw.mockResolvedValue([
    {
      business_name: "Atlanta Shine",
      owner_first_name: "Miles",
      slug: "atlanta-shine",
      storefront_enabled: true,
      external_phone: "+14041000006",
      account_phone: "+14041000006",
      account_email: "owner@shine.example.com",
    },
  ]);
  resend.send.mockResolvedValue({ status: "sent", id: "re_123" });
});

describe("sendOutboundEmail without an inbox", () => {
  it("sends through Resend as the business, with a coded reply-to", async () => {
    const result = await sendOutboundEmail({
      tenantId: "tenant-1",
      toEmail: "jane@example.com",
      subject: "Invitation: Lawn visit",
      bodyText: "See you Tuesday.",
      trigger: "schedule_change",
      ccProviderEmail: true,
      attachments: [
        {
          filename: "invite.ics",
          content: Buffer.from("BEGIN:VCALENDAR"),
          contentType: "text/calendar; method=REQUEST; charset=UTF-8",
        },
      ],
      replyCode: "k7f2qabc2345",
      idempotencyKey: "calendar-invite:uid-1:jane@example.com",
    });

    expect(result).toEqual({ messageId: "re_123", threadId: "", status: "sent" });
    expect(agentmailSend).not.toHaveBeenCalled();
    const sent = resend.send.mock.calls[0]![0];
    expect(sent.from).toBe('"Atlanta Shine via Village" <replies@mail.village.example.com>');
    expect(sent.replyTo).toBe("replies+k7f2qabc2345@mail.village.example.com");
    expect(sent.cc).toEqual(["owner@shine.example.com"]);
    expect(sent.attachments[0]).toMatchObject({
      filename: "invite.ics",
      contentType: "text/calendar; method=REQUEST; charset=UTF-8",
      content: Buffer.from("BEGIN:VCALENDAR").toString("base64"),
    });
    expect(sent.idempotencyKey).toBe("calendar-invite:uid-1:jane@example.com");
    // A caller's code is reused, not replaced.
    expect(db.routeUpsert).not.toHaveBeenCalled();
    expect(db.ledgerCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ provider: "resend", externalId: "re_123" }) }),
    );
  });

  it("saves a reply route for the recipient when the caller has none", async () => {
    await sendOutboundEmail({
      tenantId: "tenant-1",
      toEmail: "Jane@Example.com",
      subject: "Your quote",
      bodyText: "Here it is.",
      trigger: "quote_delivery",
      messageType: undefined,
      conversationId: "conv-1",
    });

    const route = db.routeUpsert.mock.calls[0]![0];
    expect(route.create).toMatchObject({
      tenantId: "tenant-1",
      kind: "email",
      recipientEmail: "jane@example.com",
      conversationId: "conv-1",
    });
    expect(resend.send.mock.calls[0]![0].replyTo).toBe(
      `replies+${route.where.code}@mail.village.example.com`,
    );
  });

  it("sends the provider's own welcome from Village with a working unsubscribe", async () => {
    await sendOutboundEmail({
      tenantId: "tenant-1",
      toEmail: "owner@shine.example.com",
      subject: "Village is ready",
      bodyText: "Welcome.",
      trigger: "welcome",
    });

    const sent = resend.send.mock.calls[0]![0];
    expect(sent.from).toBe('"Village" <replies@mail.village.example.com>');
    expect(sent.headers["List-Unsubscribe"]).toMatch(
      /^<mailto:replies\+[a-z0-9]{12}@mail\.village\.example\.com\?subject=unsubscribe>$/,
    );
    const kinds = db.routeUpsert.mock.calls.map((c) => c[0].create.kind);
    expect(kinds).toEqual(expect.arrayContaining(["welcome", "unsubscribe"]));
  });

  it("stays blocked when Resend isn't configured either", async () => {
    resend.configured = false;
    const result = await sendOutboundEmail({
      tenantId: "tenant-1",
      toEmail: "jane@example.com",
      subject: "Hi",
      bodyText: "Hi",
      trigger: "welcome",
    });
    expect(result).toMatchObject({ status: "blocked", reason: "no_email_endpoint" });
    expect(resend.send).not.toHaveBeenCalled();
  });

  it("reports a Resend failure so callers can retry", async () => {
    resend.send.mockResolvedValue({ status: "failed", error: "resend_429: rate limited" });
    const result = await sendOutboundEmail({
      tenantId: "tenant-1",
      toEmail: "jane@example.com",
      subject: "Hi",
      bodyText: "Hi",
      trigger: "welcome",
    });
    expect(result).toMatchObject({ status: "failed", reason: "resend_429: rate limited" });
    expect(db.ledgerCreate).not.toHaveBeenCalled();
  });
});

describe("sendOutboundEmail with an inbox", () => {
  it("keeps sending through AgentMail", async () => {
    db.endpointFindFirst.mockResolvedValue({
      externalId: "inbox-1",
      warmupStartedAt: null,
      address: "shine@mail.village.example.com",
    });
    agentmailSend.mockResolvedValue({ status: "sent", messageId: "am-1", threadId: "th-1" });

    await sendOutboundEmail({
      tenantId: "tenant-1",
      toEmail: "jane@example.com",
      subject: "Hi",
      bodyText: "Hi",
      trigger: "welcome",
    });

    expect(resend.send).not.toHaveBeenCalled();
    const sent = agentmailSend.mock.calls[0]![0];
    // The unsubscribe address now has an inbox behind it.
    expect(sent.headers["List-Unsubscribe"]).toMatch(/^<mailto:replies\+/);
  });
});
