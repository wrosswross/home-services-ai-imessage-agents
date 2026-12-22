import { describe, it, expect, vi, beforeEach } from "vitest";

import { stubBlooioClient } from "@/__tests__/helpers/blooio-client-mock";

const mockCreateGroup = vi.hoisted(() => vi.fn());
const mockGetSnapshot = vi.hoisted(() => vi.fn());
const mockGetSmsSender = vi.hoisted(() => vi.fn());
const mockFindMany = vi.hoisted(() => vi.fn());
const mockFindFirst = vi.hoisted(() => vi.fn());
const mockActorUpsert = vi.hoisted(() => vi.fn());
const mockConversationCreate = vi.hoisted(() => vi.fn());
const mockParticipantCreateMany = vi.hoisted(() => vi.fn());
const mockConversationContextCreate = vi.hoisted(() => vi.fn());
const mockLoggerError = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());

vi.mock("@/lib/channels/blooio/client", async (importOriginal) =>
  stubBlooioClient(importOriginal, {
    blooioCreateGroupChat: mockCreateGroup,
    blooioSendMessage: vi.fn(),
  }),
);
vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: mockGetSnapshot,
}));
vi.mock("@/lib/delivery/sms-sender", () => ({
  getSmsSenderAddress: mockGetSmsSender,
}));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: mockLoggerError },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
    conversation: {
      findMany: mockFindMany,
      create: mockConversationCreate,
    },
    actor: {
      findFirst: mockFindFirst,
      upsert: mockActorUpsert,
    },
    conversationParticipant: {
      createMany: mockParticipantCreateMany,
    },
    conversationContext: {
      create: mockConversationContextCreate,
    },
  },
}));

import { resolveCustomerCoordinationSmsTarget } from "@/lib/delivery/customer-provider-group";

const GROUP_OPENER =
  "Hi, this is Village, an assistant for Pro Wash. I've started a groupchat with you and Pat. You can text this thread about scheduling or any questions you may have.";

beforeEach(() => {
  vi.clearAllMocks();
  mockGetSmsSender.mockResolvedValue("+14041000005");
  mockGetSnapshot.mockResolvedValue({
    ownerPhone: "+14045550001",
    businessName: "Pro Wash",
    ownerFirstName: "Pat",
  });
  mockFindFirst.mockResolvedValue({ id: "prov-actor", phoneE164: "+14045550001" });
  mockFindMany.mockResolvedValue([]);
  mockCreateGroup.mockResolvedValue({
    messageSid: "m1",
    status: "accepted",
    groupId: "grp-abc",
  });
  mockQueryRaw.mockResolvedValue([{ name: "Charles Reyes" }]);
  mockActorUpsert.mockResolvedValue({ id: "cust-actor" });
  mockConversationCreate.mockResolvedValue({ id: "conv-group" });
  mockParticipantCreateMany.mockResolvedValue({ count: 2 });
  mockConversationContextCreate.mockResolvedValue({ conversationId: "conv-group" });
});

describe("resolveCustomerCoordinationSmsTarget", () => {
  it("creates a provider+customer group when none exists", async () => {
    const target = await resolveCustomerCoordinationSmsTarget({
      tenantId: "tenant-1",
      customerPhoneE164: "+14045550999",
    });

    expect(mockCreateGroup).toHaveBeenCalledWith(
      expect.objectContaining({
        fromPhoneE164: "+14041000005",
        recipientPhonesE164: ["+14045550999", "+14045550001"],
        body: GROUP_OPENER,
      }),
    );
    expect(target).toMatchObject({
      chatId: "grp-abc",
      conversationId: "conv-group",
      isGroup: true,
    });
    expect(mockConversationCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          mode: "customer_group",
          blooioSid: "group:grp-abc",
          // Without this the homeowner scheduling tools cannot read the
          // provider's calendar from inside the group thread.
          linkedProviderProfileId: "tenant-1",
        }),
      }),
    );
    expect(mockActorUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { phoneE164: "+14045550999" },
        create: expect.objectContaining({
          firstName: "Charles",
          lastName: "Reyes",
        }),
      }),
    );
    // Village-created groups skip the setup wizard.
    expect(mockConversationContextCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        conversationId: "conv-group",
        collectedFacts: {
          __village_created_group: true,
          __group_setup_state: "done",
        },
      }),
    });
  });

  it("uses a caller's opener (move-to-group handoff) and flags the group as just created", async () => {
    const line = "Adding Reed from Clearwater Pro Wash so you two can talk directly.";
    const target = await resolveCustomerCoordinationSmsTarget({
      tenantId: "tenant-1",
      customerPhoneE164: "+14045550999",
      opener: line,
    });
    expect(mockCreateGroup).toHaveBeenCalledWith(expect.objectContaining({ body: line }));
    expect(target).toMatchObject({ isGroup: true, created: true });
  });

  it("reuses an existing group conversation", async () => {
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

    const target = await resolveCustomerCoordinationSmsTarget({
      tenantId: "tenant-1",
      customerPhoneE164: "+14045550999",
    });

    expect(mockCreateGroup).not.toHaveBeenCalled();
    expect(target).toMatchObject({
      chatId: "grp-old",
      conversationId: "conv-existing",
      isGroup: true,
    });
  });

  it("reuses a group when stored participant phones are un-normalized vs E.164 args", async () => {
    mockFindMany.mockResolvedValueOnce([
      {
        id: "conv-drift",
        blooioSid: "group:grp-drift",
        participants: [
          { phoneE164: "14045550999", role: "homeowner" },
          { phoneE164: "4045550001", role: "provider" },
        ],
      },
    ]);

    const target = await resolveCustomerCoordinationSmsTarget({
      tenantId: "tenant-1",
      customerPhoneE164: "+14045550999",
    });

    expect(mockCreateGroup).not.toHaveBeenCalled();
    expect(target).toMatchObject({
      chatId: "grp-drift",
      conversationId: "conv-drift",
      isGroup: true,
    });
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          participants: {
            some: expect.objectContaining({
              OR: expect.arrayContaining([
                {
                  phoneE164: {
                    in: expect.arrayContaining([
                      "+14045550999",
                      "14045550999",
                      "4045550999",
                    ]),
                  },
                },
                { phoneE164: { endsWith: "4045550999" } },
              ]),
            }),
          },
        }),
      }),
    );
  });

  it("uses a status opener that does not mention Document or Receipt", async () => {
    for (const eventKind of ["starts_soon", "on_the_way", "arrived"] as const) {
      mockCreateGroup.mockClear();
      await resolveCustomerCoordinationSmsTarget({
        tenantId: "tenant-1",
        customerPhoneE164: "+14045550999",
        eventKind,
      });
      expect(mockCreateGroup).toHaveBeenCalledWith(
        expect.objectContaining({
          body: GROUP_OPENER,
        }),
      );
      const body = mockCreateGroup.mock.calls[0]?.[0]?.body as string;
      expect(body).not.toMatch(/Document|Receipt/);
    }
  });

  it("uses a plain opener when eventKind is omitted or is document/receipt", async () => {
    await resolveCustomerCoordinationSmsTarget({
      tenantId: "tenant-1",
      customerPhoneE164: "+14045550999",
    });
    expect(mockCreateGroup).toHaveBeenCalledWith(
      expect.objectContaining({
        body: GROUP_OPENER,
      }),
    );
    expect(mockCreateGroup.mock.calls[0]?.[0]?.body as string).not.toMatch(
      /coming next|Document|Receipt/,
    );

    mockCreateGroup.mockClear();
    await resolveCustomerCoordinationSmsTarget({
      tenantId: "tenant-1",
      customerPhoneE164: "+14045550999",
      eventKind: "document",
    });
    expect(mockCreateGroup).toHaveBeenCalledWith(
      expect.objectContaining({
        body: GROUP_OPENER,
      }),
    );

    mockCreateGroup.mockClear();
    await resolveCustomerCoordinationSmsTarget({
      tenantId: "tenant-1",
      customerPhoneE164: "+14045550999",
      isReceipt: true,
    });
    expect(mockCreateGroup).toHaveBeenCalledWith(
      expect.objectContaining({
        body: GROUP_OPENER,
      }),
    );
  });

  it("falls back to 1:1 when provider phone is missing and logs loudly", async () => {
    mockGetSnapshot.mockResolvedValueOnce({ ownerPhone: null });
    mockFindFirst.mockResolvedValueOnce({ id: "prov-actor", phoneE164: null });

    const target = await resolveCustomerCoordinationSmsTarget({
      tenantId: "tenant-1",
      customerPhoneE164: "+14045550999",
    });

    expect(mockCreateGroup).not.toHaveBeenCalled();
    expect(target).toMatchObject({
      chatId: "+14045550999",
      isGroup: false,
      fallbackReason: "provider_phone_missing",
    });
    expect(mockLoggerError).toHaveBeenCalledWith(
      "customer_provider_group.provider_phone_missing",
      expect.objectContaining({ tenantId: "tenant-1" }),
    );
  });

  it("falls back to 1:1 when customer phone equals provider phone (dual-role)", async () => {
    const dualRole = "+14045550001";
    mockGetSnapshot.mockResolvedValueOnce({
      ownerPhone: dualRole,
      businessName: "Pro Wash",
    });
    mockFindFirst.mockResolvedValueOnce({ id: "prov-actor", phoneE164: dualRole });

    const target = await resolveCustomerCoordinationSmsTarget({
      tenantId: "tenant-1",
      customerPhoneE164: dualRole,
    });

    // Cannot open a group with one phone twice; still return a sendable 1:1 target.
    expect(mockCreateGroup).not.toHaveBeenCalled();
    expect(target).toMatchObject({
      chatId: dualRole,
      conversationId: null,
      isGroup: false,
      fromPhoneE164: "+14041000005",
    });
  });

  it("falls back to 1:1 when group create fails", async () => {
    mockCreateGroup.mockResolvedValueOnce({
      messageSid: "",
      status: "failed",
      error: "boom",
      groupId: null,
    });

    const target = await resolveCustomerCoordinationSmsTarget({
      tenantId: "tenant-1",
      customerPhoneE164: "+14045550999",
    });

    expect(target).toMatchObject({
      chatId: "+14045550999",
      isGroup: false,
    });
  });
});
