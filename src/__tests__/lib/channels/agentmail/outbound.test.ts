import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindUnique = vi.hoisted(() => vi.fn());
const mockPrefsCreate = vi.hoisted(() => vi.fn());
const mockPrefsUpdate = vi.hoisted(() => vi.fn());
const mockFindFirst = vi.hoisted(() => vi.fn());
const mockSuppressionFindUnique = vi.hoisted(() => vi.fn());
const mockSuppressionFindFirst = vi.hoisted(() => vi.fn());
const mockOverrideFindUnique = vi.hoisted(() => vi.fn());
const mockTransportLedgerCreate = vi.hoisted(() => vi.fn());
const mockOutboundQueueCreate = vi.hoisted(() => vi.fn());
const mockActorFindFirst = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockTransportLedgerCount = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    providerPreferences: {
      findUnique: mockFindUnique,
      create: mockPrefsCreate,
      update: mockPrefsUpdate,
    },
    channelEndpoint: { findFirst: mockFindFirst },
    suppression: {
      findUnique: mockSuppressionFindUnique,
      findFirst: mockSuppressionFindFirst,
    },
    customerCommunicationOverride: { findUnique: mockOverrideFindUnique },
    transportLedger: { create: mockTransportLedgerCreate, count: mockTransportLedgerCount },
    outboundQueueItem: { create: mockOutboundQueueCreate },
    actor: { findFirst: mockActorFindFirst },
    $queryRaw: mockQueryRaw,
  },
}));

const mockAgentmailSendMessage = vi.hoisted(() => vi.fn());
vi.mock("@/lib/channels/agentmail/client", () => ({
  agentmailSendMessage: mockAgentmailSendMessage,
}));

vi.mock("@/lib/channels/agentmail/format-html", () => ({
  buildSignatureBlock: vi.fn(() => "<p>-- Village Provider</p>"),
  buildSignatureText: vi.fn(() => "\n-----\nVillage Provider"),
  formatReplyHtml: vi.fn((text: string, sig: string) => `<p>${text}</p>${sig}`),
  formatReplyText: vi.fn((text: string, sig: string) => `${text}${sig}`),
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { sendOutboundEmail } from "@/lib/channels/agentmail/outbound";

const BASE_PREFS = {
  proactiveEnabled: true,
  channelPolicy: {
    email: {
      outboundEnabled: true,
      quoteDelivery: true,
      invoiceDelivery: true,
      quoteFollowUps: true,
      paymentReminders: true,
      jobCompletionReport: true,
      seasonalOutreach: true,
    },
  },
  quietHoursStart: null,
  quietHoursEnd: null,
  quietHoursTimezone: null,
};

const BASE_OPTS = {
  tenantId: "tenant-1",
  toEmail: "customer@example.com",
  subject: "Your quote",
  bodyText: "Here is your quote.",
  trigger: "quote_delivery" as const,
};

beforeEach(() => {
  vi.clearAllMocks();

  mockFindUnique.mockResolvedValue(BASE_PREFS);
  mockFindFirst.mockResolvedValue({
    externalId: "inbox-ext-1",
    warmupStartedAt: null,
    address: "provider@village.agentmail.to",
  });
  mockSuppressionFindUnique.mockResolvedValue(null);
  mockSuppressionFindFirst.mockResolvedValue(null);
  mockOverrideFindUnique.mockResolvedValue(null);
  mockQueryRaw.mockResolvedValue([
    {
      business_name: "Atlanta Shine",
      owner_first_name: "Miles",
      slug: "atlanta-shine",
      storefront_enabled: true,
      external_phone: "+14041000006",
      account_phone: "+14041000006",
      account_email: "miles@atlanta-shine.example.com",
    },
  ]);
  mockActorFindFirst.mockResolvedValue(null);
  mockAgentmailSendMessage.mockResolvedValue({
    status: "sent",
    messageId: "msg-001",
    threadId: "thread-001",
  });
  mockTransportLedgerCreate.mockResolvedValue({});
  mockTransportLedgerCount.mockResolvedValue(0);
  mockPrefsCreate.mockImplementation(async ({ data }: { data: { tenantId: string } }) => ({
    ...BASE_PREFS,
    proactiveEnabled: true,
    channelPolicy: { email: { outboundEnabled: true, quoteDelivery: true } },
    tenantId: data.tenantId,
  }));
  mockPrefsUpdate.mockImplementation(async () => BASE_PREFS);
});

describe("sendOutboundEmail", () => {
  it("creates provider preferences when missing and sends email", async () => {
    mockFindUnique.mockResolvedValueOnce(null).mockResolvedValue(BASE_PREFS);

    const result = await sendOutboundEmail(BASE_OPTS);

    expect(mockPrefsCreate).toHaveBeenCalled();
    expect(result.status).toBe("sent");
    expect(mockAgentmailSendMessage).toHaveBeenCalled();
  });

  it("sends when channel policy is empty (transactional defaults on)", async () => {
    mockFindUnique.mockResolvedValue({
      proactiveEnabled: true,
      channelPolicy: {},
      quietHoursStart: null,
      quietHoursEnd: null,
      quietHoursTimezone: null,
    });

    const result = await sendOutboundEmail(BASE_OPTS);

    expect(result.status).toBe("sent");
    expect(mockAgentmailSendMessage).toHaveBeenCalled();
  });

  it("returns blocked when proactiveEnabled is false", async () => {
    mockFindUnique.mockResolvedValue({
      ...BASE_PREFS,
      proactiveEnabled: false,
    });

    const result = await sendOutboundEmail(BASE_OPTS);

    expect(result.status).toBe("blocked");
    expect(result.reason).toBe("messaging_off");
    expect(mockAgentmailSendMessage).not.toHaveBeenCalled();
  });

  it("returns blocked when outboundEnabled is false", async () => {
    mockFindUnique.mockResolvedValue({
      ...BASE_PREFS,
      channelPolicy: { email: { outboundEnabled: false } },
    });

    const result = await sendOutboundEmail(BASE_OPTS);

    expect(result.status).toBe("blocked");
    expect(result.reason).toBe("no_channel");
  });

  it("returns blocked when feature toggle is off for the trigger", async () => {
    mockFindUnique.mockResolvedValue({
      ...BASE_PREFS,
      channelPolicy: {
        email: { outboundEnabled: true, quoteDelivery: false },
      },
    });

    const result = await sendOutboundEmail(BASE_OPTS);

    expect(result.status).toBe("blocked");
    expect(result.reason).toBe("no_channel");
    expect(mockAgentmailSendMessage).not.toHaveBeenCalled();
  });

  it("gates initial calendar invites independently from quote delivery", async () => {
    mockFindUnique.mockResolvedValue({
      ...BASE_PREFS,
      channelPolicy: {
        email: { outboundEnabled: true, quoteDelivery: false },
        customerCommunication: { calendarInvites: true },
      },
    });

    const result = await sendOutboundEmail({
      ...BASE_OPTS,
      trigger: "calendar_invite",
    });

    expect(result.status).toBe("sent");
    expect(mockAgentmailSendMessage).toHaveBeenCalledOnce();
  });

  it("blocks new calendar invites when their typed control is off", async () => {
    mockFindUnique.mockResolvedValue({
      ...BASE_PREFS,
      channelPolicy: {
        email: { outboundEnabled: true, quoteDelivery: true },
        customerCommunication: { calendarInvites: false },
      },
    });

    const result = await sendOutboundEmail({
      ...BASE_OPTS,
      trigger: "calendar_invite",
    });

    expect(result).toMatchObject({
      status: "blocked",
      reason: "message_off",
    });
    expect(mockAgentmailSendMessage).not.toHaveBeenCalled();
  });

  it("allows a tenant-scoped customer override to authorize the invite", async () => {
    mockFindUnique.mockResolvedValue({
      ...BASE_PREFS,
      channelPolicy: {
        email: { outboundEnabled: true },
        customerCommunication: { calendarInvites: false },
      },
    });
    mockOverrideFindUnique.mockResolvedValue({ enabled: true });

    const result = await sendOutboundEmail({
      ...BASE_OPTS,
      trigger: "calendar_invite",
      customerId: "cust-1",
    });

    expect(result.status).toBe("sent");
    expect(mockAgentmailSendMessage).toHaveBeenCalledOnce();
  });

  it("keeps schedule changes informational when new invites are off", async () => {
    mockFindUnique.mockResolvedValue({
      ...BASE_PREFS,
      channelPolicy: {
        email: { outboundEnabled: true },
        customerCommunication: { calendarInvites: false },
      },
    });

    const result = await sendOutboundEmail({
      ...BASE_OPTS,
      trigger: "schedule_change",
    });

    expect(result.status).toBe("sent");
  });

  it("sends always-on schedule changes while proactive messages are paused", async () => {
    mockFindUnique.mockResolvedValue({
      ...BASE_PREFS,
      proactiveEnabled: false,
      channelPolicy: { email: { outboundEnabled: true } },
    });

    const result = await sendOutboundEmail({
      ...BASE_OPTS,
      trigger: "schedule_change",
    });

    expect(result.status).toBe("sent");
    expect(mockAgentmailSendMessage).toHaveBeenCalledOnce();
  });

  it("defaults receipt delivery on and respects an explicit opt-out", async () => {
    const defaultResult = await sendOutboundEmail({
      ...BASE_OPTS,
      trigger: "receipt_delivery",
    });
    expect(defaultResult.status).toBe("sent");

    vi.clearAllMocks();
    mockFindUnique.mockResolvedValue({
      ...BASE_PREFS,
      channelPolicy: {
        email: { outboundEnabled: true, receiptDelivery: false },
      },
    });

    const disabledResult = await sendOutboundEmail({
      ...BASE_OPTS,
      trigger: "receipt_delivery",
    });
    expect(disabledResult).toMatchObject({
      status: "blocked",
      reason: "message_off",
    });
  });

  it("queues attachment mail during quiet hours instead of sending or dropping", async () => {
    mockFindUnique.mockResolvedValue({
      ...BASE_PREFS,
      quietHoursStart: "00:00",
      quietHoursEnd: "23:59",
      quietHoursTimezone: "UTC",
    });

    const result = await sendOutboundEmail({
      ...BASE_OPTS,
      trigger: "receipt_delivery",
      attachments: [
        {
          filename: "receipt.pdf",
          content: Buffer.from("pdf"),
          contentType: "application/pdf",
        },
      ],
    });

    expect(result.status).toBe("queued");
    expect(result.reason).toBe("quiet_hours_deferred");
    expect(mockOutboundQueueCreate).toHaveBeenCalledOnce();
    expect(mockAgentmailSendMessage).not.toHaveBeenCalled();
  });

  it("returns suppressed when recipient is in suppression list", async () => {
    mockSuppressionFindUnique.mockResolvedValue({
      id: "sup-1",
      reason: "bounced",
      allowedAt: null,
    });

    const result = await sendOutboundEmail(BASE_OPTS);

    expect(result.status).toBe("suppressed");
    expect(result.reason).toBe("bounced");
    expect(mockAgentmailSendMessage).not.toHaveBeenCalled();
  });

  it("keeps a suppression-list hit distinct from a provider policy block", async () => {
    mockFindUnique.mockResolvedValue({
      ...BASE_PREFS,
      proactiveEnabled: false,
      channelPolicy: {
        email: { outboundEnabled: false, quoteDelivery: false },
      },
    });
    mockSuppressionFindUnique.mockResolvedValue({
      id: "sup-1",
      reason: "bounced",
      allowedAt: null,
    });

    const result = await sendOutboundEmail(BASE_OPTS);

    expect(result.status).toBe("suppressed");
    expect(result.reason).toBe("bounced");
    expect(result.status).not.toBe("blocked");
    expect(mockAgentmailSendMessage).not.toHaveBeenCalled();
  });

  it("returns blocked when no email endpoint exists", async () => {
    mockFindFirst.mockResolvedValue(null);

    const result = await sendOutboundEmail(BASE_OPTS);

    expect(result.status).toBe("blocked");
    expect(result.reason).toBe("no_email_endpoint");
  });

  it("successful send records TransportLedger row and returns sent", async () => {
    const result = await sendOutboundEmail(BASE_OPTS);

    expect(result.status).toBe("sent");
    expect(result.messageId).toBe("msg-001");
    expect(result.threadId).toBe("thread-001");

    expect(mockTransportLedgerCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: "tenant-1",
        channel: "email",
        direction: "outbound",
        provider: "agentmail",
        externalId: "msg-001",
      }),
    });
  });

  describe("internal_review trigger is exempt from the policy stack", () => {
    const INTERNAL_OPTS = {
      tenantId: "00000000-0000-0000-0000-000000000000",
      toEmail: "avery@village.example.com",
      subject: "Student verification — John",
      bodyText: "Review please.",
      bodyHtml: "<p>Review please.</p>",
      trigger: "internal_review" as const,
    };

    it("sends even when proactive/feature prefs would block (never reads prefs)", async () => {
      mockFindUnique.mockResolvedValue({
        ...BASE_PREFS,
        proactiveEnabled: false,
        channelPolicy: { email: { outboundEnabled: false } },
      });

      const result = await sendOutboundEmail(INTERNAL_OPTS);

      expect(result.status).toBe("sent");
      expect(mockAgentmailSendMessage).toHaveBeenCalled();
      // Policy prefs are not even consulted for exempt triggers.
      expect(mockFindUnique).not.toHaveBeenCalled();
    });

    it("bypasses quiet hours (sends immediately, never queues)", async () => {
      mockFindUnique.mockResolvedValue({
        ...BASE_PREFS,
        quietHoursStart: "00:00",
        quietHoursEnd: "23:59",
        quietHoursTimezone: "UTC",
      });

      const result = await sendOutboundEmail(INTERNAL_OPTS);

      expect(result.status).toBe("sent");
      expect(mockOutboundQueueCreate).not.toHaveBeenCalled();
      expect(mockAgentmailSendMessage).toHaveBeenCalled();
    });

    it("bypasses warmup throttle even when the daily limit is exceeded", async () => {
      mockFindFirst.mockResolvedValue({
        externalId: "inbox-ext-1",
        warmupStartedAt: new Date(),
        address: "welcome@mail.village.example.com",
      });
      mockTransportLedgerCount.mockResolvedValue(9999);

      const result = await sendOutboundEmail(INTERNAL_OPTS);

      expect(result.status).toBe("sent");
      expect(mockOutboundQueueCreate).not.toHaveBeenCalled();
      expect(mockAgentmailSendMessage).toHaveBeenCalled();
    });

    it("still honors the suppression list (harmless safety check)", async () => {
      mockSuppressionFindUnique.mockResolvedValue({ reason: "complained" });

      const result = await sendOutboundEmail(INTERNAL_OPTS);

      expect(result.status).toBe("suppressed");
      expect(mockAgentmailSendMessage).not.toHaveBeenCalled();
    });
  });

  it("ccProviderOnAll includes provider email in CC", async () => {
    mockFindUnique.mockResolvedValue({
      ...BASE_PREFS,
      channelPolicy: {
        email: { outboundEnabled: true, quoteDelivery: true, ccProviderOnAll: true },
      },
    });
    mockActorFindFirst.mockResolvedValue({ email: "owner@atlanta-shine.example.com" });

    await sendOutboundEmail(BASE_OPTS);

    expect(mockAgentmailSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        cc: ["owner@atlanta-shine.example.com"],
      }),
    );
  });
});
