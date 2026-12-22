import { describe, it, expect, vi, beforeEach } from "vitest";

const mockActorUpsert = vi.hoisted(() => vi.fn());
const mockConversationFindUnique = vi.hoisted(() => vi.fn());
const mockConversationCreate = vi.hoisted(() => vi.fn());
const mockConversationUpdate = vi.hoisted(() => vi.fn());
const mockParticipantCreate = vi.hoisted(() => vi.fn());
const mockMessageCreate = vi.hoisted(() => vi.fn());
const mockMessageAttachmentCreate = vi.hoisted(() => vi.fn());
const mockCreateInboxTask = vi.hoisted(() => vi.fn());
const mockReopenInboxTask = vi.hoisted(() => vi.fn());
const mockNotifyProvider = vi.hoisted(() => vi.fn());
const mockProviderPrefsFindUnique = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { upsert: mockActorUpsert },
    conversation: {
      findUnique: mockConversationFindUnique,
      create: mockConversationCreate,
      update: mockConversationUpdate,
    },
    conversationParticipant: { create: mockParticipantCreate },
    message: { create: mockMessageCreate },
    messageAttachment: { create: mockMessageAttachmentCreate },
    providerPreferences: { findUnique: mockProviderPrefsFindUnique },
    inboxTask: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}));

vi.mock("@/lib/inbox/test-lead-phone", () => ({
  isTestLeadPhone: vi.fn(async () => false),
}));

vi.mock("@/lib/inbox/create-inbox-task", () => ({
  createInboxTask: mockCreateInboxTask,
}));

vi.mock("@/lib/inbox/task-lifecycle", () => ({
  reopenInboxTask: mockReopenInboxTask,
}));

vi.mock("@/lib/delivery/notify-provider", () => ({
  notifyProvider: mockNotifyProvider,
}));

import { receiveStorefrontBooking } from "@/lib/inbox/receive-storefront-booking";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const ACTOR_ID = "22222222-2222-4222-8222-222222222222";
const CONVERSATION_ID = "33333333-3333-4333-8333-333333333333";
const BOOKING_ID = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  vi.clearAllMocks();
  mockActorUpsert.mockResolvedValue({ id: ACTOR_ID });
  mockConversationFindUnique.mockResolvedValue(null);
  mockConversationCreate.mockResolvedValue({ id: CONVERSATION_ID });
  mockConversationUpdate.mockResolvedValue({});
  mockParticipantCreate.mockResolvedValue({});
  mockMessageCreate.mockResolvedValue({ id: "msg-1" });
  mockMessageAttachmentCreate.mockResolvedValue({});
  mockProviderPrefsFindUnique.mockResolvedValue(null);
  mockCreateInboxTask.mockResolvedValue({ ok: true, taskId: "task-1", created: true });
  mockReopenInboxTask.mockResolvedValue({ ok: false, reason: "task_not_found" });
  mockNotifyProvider.mockResolvedValue({ ok: true });
});

describe("receiveStorefrontBooking", () => {
  it("creates a homeowner_dm thread, an inbound message, a Needs You task, and texts the provider", async () => {
    const result = await receiveStorefrontBooking({
      tenantId: TENANT_ID,
      customerName: "TestyTester",
      customerPhone: "4045550123",
      serviceName: "Lawn mowing",
      scheduledAt: "2026-08-01T14:00:00.000Z",
      addressLine1: "123 Main St",
      bookingId: BOOKING_ID,
    });

    expect(result).toEqual({
      ok: true,
      conversationId: CONVERSATION_ID,
      taskId: "task-1",
      smsSent: true,
    });

    expect(mockActorUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { phoneE164: "+14045550123" },
        create: expect.objectContaining({ kind: "homeowner", firstName: "TestyTester" }),
      }),
    );

    expect(mockConversationCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: TENANT_ID,
          mode: "homeowner_dm",
          linkedProviderProfileId: TENANT_ID,
        }),
      }),
    );

    expect(mockMessageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          conversationId: CONVERSATION_ID,
          direction: "inbound",
          status: "received",
          body: expect.stringContaining("TestyTester booked Lawn mowing"),
        }),
      }),
    );

    expect(mockReopenInboxTask).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "callback_requested",
        reason: "new_customer_decision",
      }),
    );
    expect(mockCreateInboxTask).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        kind: "callback_requested",
        referencedConversationId: CONVERSATION_ID,
        metadata: expect.objectContaining({
          trigger: "storefront_booking",
          customerName: "TestyTester",
          serviceName: "Lawn mowing",
          bookingId: BOOKING_ID,
        }),
      }),
    );

    expect(mockNotifyProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        message: expect.stringContaining("TestyTester booked Lawn mowing"),
        sourceConversationId: CONVERSATION_ID,
      }),
    );
    const notifyMessage = mockNotifyProvider.mock.calls[0][0].message as string;
    expect(notifyMessage).toContain("Phone: (404) 555-0123");
    expect(notifyMessage).toContain("Check Inbox → Needs You.");
    expect(notifyMessage).not.toContain("Email:");
    expect(notifyMessage).not.toContain("Note:");
    expect(notifyMessage).not.toContain("Photos:");
  });

  it("includes customer email in the provider SMS when provided", async () => {
    await receiveStorefrontBooking({
      tenantId: TENANT_ID,
      customerName: "Jordan Smith",
      customerPhone: "4045550199",
      customerEmail: "jordan@example.com",
      serviceName: "Lawn Care",
      scheduledAt: "2026-07-19T14:00:00.000Z",
    });

    const notifyMessage = mockNotifyProvider.mock.calls[0][0].message as string;
    expect(notifyMessage).toContain("Jordan Smith booked Lawn Care");
    expect(notifyMessage).toContain("Phone: (404) 555-0199");
    expect(notifyMessage).toContain("Email: jordan@example.com");
    expect(notifyMessage).toContain("Check Inbox → Needs You.");
  });

  it("includes notes and photo media in the provider SMS when provided", async () => {
    const photoUrls = [
      "https://cdn.example.com/chat-media/p1.jpg",
      "https://cdn.example.com/chat-media/p2.jpg",
    ];

    await receiveStorefrontBooking({
      tenantId: TENANT_ID,
      customerName: "Jordan Smith",
      customerPhone: "4045550199",
      customerEmail: "jordan@example.com",
      serviceName: "Lawn Care",
      scheduledAt: "2026-07-19T14:00:00.000Z",
      notes: "Gate code 1234 — dog in backyard",
      photoUrls,
    });

    expect(mockMessageAttachmentCreate).toHaveBeenCalledTimes(2);
    expect(mockNotifyProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaImageUrls: photoUrls,
      }),
    );
    const notifyMessage = mockNotifyProvider.mock.calls[0][0].message as string;
    expect(notifyMessage).toContain("Note: Gate code 1234 — dog in backyard");
    expect(notifyMessage).toContain("Photos: 2 attached");
    expect(notifyMessage).not.toContain("cdn.example.com");
  });

  it("uses quote-visit copy with contact details when quoteRequested", async () => {
    await receiveStorefrontBooking({
      tenantId: TENANT_ID,
      customerName: "Jordan Smith",
      customerPhone: "4045550199",
      customerEmail: "jordan@example.com",
      serviceName: "Lawn Care",
      scheduledAt: "2026-07-19T14:00:00.000Z",
      quoteRequested: true,
    });

    const notifyMessage = mockNotifyProvider.mock.calls[0][0].message as string;
    expect(notifyMessage).toContain("Jordan Smith requested a quote for Lawn Care");
    expect(notifyMessage).toContain("Preferred start:");
    expect(notifyMessage).toContain("Phone: (404) 555-0199");
    expect(notifyMessage).toContain("Email: jordan@example.com");
  });

  it("reuses an existing storefront-booking conversation instead of creating a new one", async () => {
    mockConversationFindUnique.mockResolvedValue({ id: CONVERSATION_ID, active: true });

    await receiveStorefrontBooking({
      tenantId: TENANT_ID,
      customerName: "TestyTester",
      customerPhone: "4045550123",
      serviceName: "Lawn mowing",
      scheduledAt: "2026-08-01T14:00:00.000Z",
    });

    expect(mockConversationCreate).not.toHaveBeenCalled();
    expect(mockParticipantCreate).not.toHaveBeenCalled();
  });

  it("rejects an invalid phone number without touching the database", async () => {
    const result = await receiveStorefrontBooking({
      tenantId: TENANT_ID,
      customerName: "TestyTester",
      customerPhone: "",
      serviceName: "Lawn mowing",
      scheduledAt: "2026-08-01T14:00:00.000Z",
    });

    expect(result).toEqual({ ok: false, reason: "invalid_phone" });
    expect(mockActorUpsert).not.toHaveBeenCalled();
  });

  it("does not re-text the provider when an open task already exists (duplicate submit)", async () => {
    mockCreateInboxTask.mockResolvedValueOnce({
      ok: true,
      taskId: "task-1",
      created: false,
    });

    const result = await receiveStorefrontBooking({
      tenantId: TENANT_ID,
      customerName: "TestyTester",
      customerPhone: "4045550123",
      serviceName: "Lawn mowing",
      scheduledAt: "2026-08-01T14:00:00.000Z",
    });

    expect(result).toEqual({
      ok: true,
      conversationId: CONVERSATION_ID,
      taskId: "task-1",
      smsSent: false,
    });
    expect(mockNotifyProvider).not.toHaveBeenCalled();
  });

  it("marks addressUnresolved tasks and softens copy away from Analytics guidance", async () => {
    const result = await receiveStorefrontBooking({
      tenantId: TENANT_ID,
      customerName: "TestyTester",
      customerPhone: "4045550123",
      serviceName: "Lawn mowing",
      scheduledAt: "2026-08-01T14:00:00.000Z",
      addressLine1: "123 Main St",
      addressFreeText: "123 Main St, Atlanta, GA 30301",
      addressUnresolved: true,
      bookingId: BOOKING_ID,
      customerId: "55555555-5555-4555-8555-555555555555",
    });

    expect(result.ok).toBe(true);
    expect(mockCreateInboxTask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Address needs review: TestyTester",
        metadata: expect.objectContaining({
          addressUnresolved: true,
          customerId: "55555555-5555-4555-8555-555555555555",
          bookingId: BOOKING_ID,
          addressFreeText: "123 Main St, Atlanta, GA 30301",
        }),
      }),
    );
    const body = mockMessageCreate.mock.calls[0][0].data.body as string;
    expect(body).toContain("Fix address");
    expect(body).not.toContain("Analytics");
  });
});
