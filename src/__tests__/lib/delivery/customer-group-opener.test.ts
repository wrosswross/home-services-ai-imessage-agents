import { beforeEach, describe, expect, it, vi } from "vitest";

import { stubBlooioClient } from "@/__tests__/helpers/blooio-client-mock";

const mockCreateGroup = vi.hoisted(() => vi.fn());
const mockGetSnapshot = vi.hoisted(() => vi.fn());
const mockGetSmsSender = vi.hoisted(() => vi.fn());
const mockFindMany = vi.hoisted(() => vi.fn());
const mockFindFirst = vi.hoisted(() => vi.fn());
const mockConversationFindFirst = vi.hoisted(() => vi.fn());
const mockActorUpsert = vi.hoisted(() => vi.fn());
const mockConversationCreate = vi.hoisted(() => vi.fn());
const mockConversationUpdate = vi.hoisted(() => vi.fn());
const mockParticipantCreateMany = vi.hoisted(() => vi.fn());
const mockConversationContextCreate = vi.hoisted(() => vi.fn());
const mockMessageCreate = vi.hoisted(() => vi.fn());
const mockLedgerCreate = vi.hoisted(() => vi.fn());
const mockMergeFacts = vi.hoisted(() => vi.fn());
const mockLoadFacts = vi.hoisted(() => vi.fn());
const mockGateSend = vi.hoisted(() => vi.fn());
const mockAdapterSend = vi.hoisted(() => vi.fn());

vi.mock("@/lib/channels/blooio/client", async (importOriginal) =>
  stubBlooioClient(importOriginal, {
    blooioCreateGroupChat: mockCreateGroup,
    blooioSendMessage: vi.fn(),
  }),
);
vi.mock("@/lib/channels/blooio/adapter", () => ({
  blooioAdapter: { send: mockAdapterSend },
}));
vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: mockGetSnapshot,
}));
// The name lookup reads the business's customer records, which this test
// does not model; an unknown customer is the simplest stand-in.
vi.mock("@/lib/identity/customer-name", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/identity/customer-name")>()),
  resolveTenantCustomerNameByPhone: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/delivery/sms-sender", () => ({
  getSmsSenderAddress: mockGetSmsSender,
}));
vi.mock("@/lib/calendar/calendar-facts", () => ({
  mergeCollectedFacts: mockMergeFacts,
  loadCollectedFacts: mockLoadFacts,
}));
vi.mock("@/lib/suppression/sms", () => ({
  gateOutboundSmsSend: mockGateSend,
}));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: {
      findMany: mockFindMany,
      findFirst: mockConversationFindFirst,
      create: mockConversationCreate,
      update: mockConversationUpdate,
    },
    actor: {
      findFirst: mockFindFirst,
      upsert: mockActorUpsert,
    },
    conversationParticipant: { createMany: mockParticipantCreateMany },
    conversationContext: { create: mockConversationContextCreate },
    message: { create: mockMessageCreate },
    transportLedger: { create: mockLedgerCreate },
  },
}));

import {
  ensureCustomerGroupWithoutSend,
  sendApprovedCustomerGroupDraft,
} from "@/lib/delivery/customer-group-opener";

beforeEach(() => {
  vi.clearAllMocks();
  mockGetSmsSender.mockResolvedValue("+14041000005");
  mockGetSnapshot.mockResolvedValue({
    ownerPhone: "+14045550001",
    businessName: "Pro Wash",
  });
  mockFindFirst.mockResolvedValue({ id: "prov-actor", phoneE164: "+14045550001" });
  mockFindMany.mockResolvedValue([]);
  mockActorUpsert.mockResolvedValue({ id: "cust-actor" });
  mockConversationCreate.mockResolvedValue({ id: "conv-pending" });
  mockParticipantCreateMany.mockResolvedValue({ count: 2 });
  mockConversationContextCreate.mockResolvedValue({ conversationId: "conv-pending" });
  mockMessageCreate.mockResolvedValue({ id: "msg-1" });
  mockLedgerCreate.mockResolvedValue({});
  mockConversationUpdate.mockResolvedValue({});
  mockMergeFacts.mockResolvedValue(undefined);
  mockLoadFacts.mockResolvedValue({});
  mockGateSend.mockResolvedValue({ allowed: true });
  mockAdapterSend.mockResolvedValue({ status: "accepted", messageSid: "sid-existing" });
});

const REQUEST_ID = "11111111-1111-4111-8111-111111111111";
const DRAFT = "Hi, this is Drew from Pro Wash. Would it be possible to reschedule?";

describe("ensureCustomerGroupWithoutSend", () => {
  it("persists a local customer_group without calling Blooio", async () => {
    const target = await ensureCustomerGroupWithoutSend({
      tenantId: "tenant-1",
      customerPhoneE164: "+14045550999",
    });

    expect(mockCreateGroup).not.toHaveBeenCalled();
    expect(target).toMatchObject({
      conversationId: "conv-pending",
      isGroup: true,
      pendingOpener: true,
    });
    expect(mockConversationCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          blooioSid: "pending-customer-group:tenant-1:+14045550999",
        }),
      }),
    );
  });

  it("reuses an existing Blooio group without sending", async () => {
    mockFindMany.mockResolvedValueOnce([
      {
        id: "conv-existing",
        blooioSid: "group:grp-old",
        participants: [
          { phoneE164: "+14045550999", role: "homeowner" },
          { phoneE164: "+14045550001", role: "provider" },
        ],
      },
    ]);

    const target = await ensureCustomerGroupWithoutSend({
      tenantId: "tenant-1",
      customerPhoneE164: "+14045550999",
    });

    expect(mockCreateGroup).not.toHaveBeenCalled();
    expect(mockConversationCreate).not.toHaveBeenCalled();
    expect(target).toMatchObject({
      chatId: "grp-old",
      conversationId: "conv-existing",
      pendingOpener: false,
    });
  });
});

describe("sendApprovedCustomerGroupDraft", () => {
  it("uses the stored draft as the Blooio opener for a pending group", async () => {
    mockConversationFindFirst.mockResolvedValueOnce({
      id: "conv-pending",
      blooioSid: "pending-customer-group:tenant-1:+14045550999",
    });
    mockCreateGroup.mockResolvedValueOnce({
      status: "accepted",
      groupId: "grp-new",
      messageSid: "sid-opener",
    });

    const result = await sendApprovedCustomerGroupDraft({
      tenantId: "tenant-1",
      requestId: REQUEST_ID,
      customerPhoneE164: "+14045550999",
      conversationId: "conv-pending",
      draftText: DRAFT,
    });

    expect(result.ok).toBe(true);
    expect(mockCreateGroup).toHaveBeenCalledWith(
      expect.objectContaining({
        body: DRAFT,
        recipientPhonesE164: ["+14045550999", "+14045550001"],
      }),
    );
    expect(mockConversationUpdate).toHaveBeenCalledWith({
      where: { id: "conv-pending" },
      data: { blooioSid: "group:grp-new" },
    });
    expect(mockMergeFacts).toHaveBeenCalledWith(
      "conv-pending",
      expect.objectContaining({
        __reschedule_opener_sends: {
          [REQUEST_ID]: { messageSid: "sid-opener" },
        },
      }),
    );
  });

  it("replays a pending-group opener without calling Blooio again", async () => {
    mockConversationFindFirst.mockResolvedValueOnce({
      id: "conv-pending",
      blooioSid: "group:grp-new",
    });
    mockLoadFacts.mockResolvedValueOnce({
      __reschedule_opener_sends: {
        [REQUEST_ID]: { messageSid: "sid-opener" },
      },
    });

    const result = await sendApprovedCustomerGroupDraft({
      tenantId: "tenant-1",
      requestId: REQUEST_ID,
      customerPhoneE164: "+14045550999",
      conversationId: "conv-pending",
      draftText: DRAFT,
    });

    expect(result).toEqual({ ok: true, messageSid: "sid-opener", replayed: true });
    expect(mockCreateGroup).not.toHaveBeenCalled();
    expect(mockAdapterSend).not.toHaveBeenCalled();
  });

  it("sends to an existing group and replays the same messageSid", async () => {
    mockConversationFindFirst.mockResolvedValue({
      id: "conv-existing",
      blooioSid: "group:grp-old",
    });

    const first = await sendApprovedCustomerGroupDraft({
      tenantId: "tenant-1",
      requestId: REQUEST_ID,
      customerPhoneE164: "+14045550999",
      conversationId: "conv-existing",
      draftText: DRAFT,
    });

    expect(first).toMatchObject({ ok: true, messageSid: "sid-existing" });
    expect(mockAdapterSend).toHaveBeenCalledTimes(1);

    mockLoadFacts.mockResolvedValueOnce({
      __reschedule_opener_sends: {
        [REQUEST_ID]: { messageSid: "sid-existing" },
      },
    });

    const retry = await sendApprovedCustomerGroupDraft({
      tenantId: "tenant-1",
      requestId: REQUEST_ID,
      customerPhoneE164: "+14045550999",
      conversationId: "conv-existing",
      draftText: DRAFT,
    });

    expect(retry).toEqual({ ok: true, messageSid: "sid-existing", replayed: true });
    expect(mockAdapterSend).toHaveBeenCalledTimes(1);
    expect(mockCreateGroup).not.toHaveBeenCalled();
  });

  it("rejects an opted-out customer before creating a Blooio group", async () => {
    mockConversationFindFirst.mockResolvedValueOnce({
      id: "conv-pending",
      blooioSid: "pending-customer-group:tenant-1:+14045550999",
    });
    mockGateSend.mockResolvedValueOnce({ allowed: false, reason: "sms_suppressed" });

    const result = await sendApprovedCustomerGroupDraft({
      tenantId: "tenant-1",
      requestId: REQUEST_ID,
      customerPhoneE164: "+14045550999",
      conversationId: "conv-pending",
      draftText: DRAFT,
    });

    expect(result).toEqual({ ok: false, messageSid: "", error: "sms_suppressed" });
    expect(mockGateSend).toHaveBeenCalledWith({ recipient: "+14045550999" });
    expect(mockCreateGroup).not.toHaveBeenCalled();
    expect(mockAdapterSend).not.toHaveBeenCalled();
  });
});
