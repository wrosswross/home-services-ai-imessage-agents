import { describe, it, expect, vi, beforeEach } from "vitest";

import { stubBlooioClient } from "@/__tests__/helpers/blooio-client-mock";

const mockCreateGroup = vi.hoisted(() => vi.fn());
const mockAddMember = vi.hoisted(() => vi.fn());
const mockGetSnapshot = vi.hoisted(() => vi.fn());
const mockGetSmsSender = vi.hoisted(() => vi.fn());
const mockFindFirst = vi.hoisted(() => vi.fn());
const mockActorFindFirst = vi.hoisted(() => vi.fn());
const mockActorUpsert = vi.hoisted(() => vi.fn());
const mockConversationCreate = vi.hoisted(() => vi.fn());
const mockParticipantCreateMany = vi.hoisted(() => vi.fn());
const mockParticipantCreate = vi.hoisted(() => vi.fn());
const mockConversationContextCreate = vi.hoisted(() => vi.fn());
const mockLoggerError = vi.hoisted(() => vi.fn());
const mockLoggerWarn = vi.hoisted(() => vi.fn());

vi.mock("@/lib/channels/blooio/client", async (importOriginal) =>
  stubBlooioClient(importOriginal, {
    blooioCreateGroupChat: mockCreateGroup,
    blooioAddGroupMember: mockAddMember,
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
  logger: { warn: mockLoggerWarn, info: vi.fn(), error: mockLoggerError },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: {
      findFirst: mockFindFirst,
      create: mockConversationCreate,
    },
    actor: {
      findFirst: mockActorFindFirst,
      upsert: mockActorUpsert,
    },
    conversationParticipant: {
      createMany: mockParticipantCreateMany,
      create: mockParticipantCreate,
    },
    conversationContext: {
      create: mockConversationContextCreate,
    },
  },
}));

import { ensureJobCrewGroup } from "@/lib/delivery/job-crew-group";

const TENANT = "11111111-1111-4111-8111-111111111111";
const BOOKING = "22222222-2222-4222-8222-222222222222";
const PROVIDER = "+14045550001";
const CREW_A = "+14045550101";
const CREW_B = "+14045550102";
const CREW_C = "+14045550103";

beforeEach(() => {
  vi.clearAllMocks();
  mockGetSmsSender.mockResolvedValue("+14041000005");
  mockGetSnapshot.mockResolvedValue({
    ownerPhone: PROVIDER,
    businessName: "Pro Wash",
  });
  mockActorFindFirst.mockResolvedValue({ id: "prov-actor", phoneE164: PROVIDER });
  mockFindFirst.mockResolvedValue(null);
  mockCreateGroup.mockResolvedValue({
    messageSid: "m1",
    status: "accepted",
    groupId: "grp-crew-1",
  });
  mockAddMember.mockResolvedValue({ ok: true });
  mockActorUpsert.mockImplementation(async ({ create }: { create: { phoneE164: string } }) => ({
    id: `actor-${create.phoneE164}`,
  }));
  mockConversationCreate.mockResolvedValue({ id: "conv-team" });
  mockParticipantCreateMany.mockResolvedValue({ count: 3 });
  mockParticipantCreate.mockResolvedValue({ id: "part-new" });
  mockConversationContextCreate.mockResolvedValue({ conversationId: "conv-team" });
});

describe("ensureJobCrewGroup", () => {
  it("creates one team_group with provider + two crew phones and stamps bookingId", async () => {
    const target = await ensureJobCrewGroup({
      tenantId: TENANT,
      bookingId: BOOKING,
      crewPhonesE164: [CREW_A, CREW_B],
      createBody: "New job assignment from Village",
    });

    expect(mockCreateGroup).toHaveBeenCalledWith(
      expect.objectContaining({
        fromPhoneE164: "+14041000005",
        recipientPhonesE164: expect.arrayContaining([PROVIDER, CREW_A, CREW_B]),
      }),
    );
    const recipients = mockCreateGroup.mock.calls[0]![0].recipientPhonesE164 as string[];
    expect(recipients).toHaveLength(3);

    expect(target).toMatchObject({
      chatId: "grp-crew-1",
      conversationId: "conv-team",
      isGroup: true,
    });
    expect(mockConversationCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          mode: "team_group",
          jobId: BOOKING,
          blooioSid: "group:grp-crew-1",
          linkedProviderProfileId: TENANT,
        }),
      }),
    );
    expect(mockConversationContextCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        conversationId: "conv-team",
        collectedFacts: expect.objectContaining({
          booking_id: BOOKING,
          __village_created_group: true,
          __group_setup_state: "done",
        }),
      }),
    });
    // Provider + two crew participants.
    expect(mockParticipantCreateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.arrayContaining([
          expect.objectContaining({ role: "provider", phoneE164: PROVIDER }),
          expect.objectContaining({ role: "crew", phoneE164: CREW_A }),
          expect.objectContaining({ role: "crew", phoneE164: CREW_B }),
        ]),
      }),
    );
  });

  it("joins a third crew phone onto the existing booking-scoped team_group", async () => {
    mockFindFirst.mockResolvedValueOnce({
      id: "conv-existing",
      blooioSid: "group:grp-old",
      participants: [
        { phoneE164: PROVIDER, role: "provider", actorId: "prov-actor" },
        { phoneE164: CREW_A, role: "crew", actorId: "crew-a" },
        { phoneE164: CREW_B, role: "crew", actorId: "crew-b" },
      ],
    });

    const target = await ensureJobCrewGroup({
      tenantId: TENANT,
      bookingId: BOOKING,
      crewPhonesE164: [CREW_C],
      createBody: "New job assignment from Village",
    });

    expect(mockCreateGroup).not.toHaveBeenCalled();
    expect(mockAddMember).toHaveBeenCalledWith(
      expect.objectContaining({
        groupId: "grp-old",
        contactId: CREW_C,
      }),
    );
    expect(mockParticipantCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          conversationId: "conv-existing",
          role: "crew",
          phoneE164: CREW_C,
        }),
      }),
    );
    expect(target).toMatchObject({
      chatId: "grp-old",
      conversationId: "conv-existing",
      isGroup: true,
    });
  });

  it("falls back to 1:1 when provider phone is missing", async () => {
    mockGetSnapshot.mockResolvedValueOnce({ ownerPhone: null });
    mockActorFindFirst.mockResolvedValueOnce({ id: "prov-actor", phoneE164: null });

    const target = await ensureJobCrewGroup({
      tenantId: TENANT,
      bookingId: BOOKING,
      crewPhonesE164: [CREW_A, CREW_B],
      createBody: "hi",
    });

    expect(mockCreateGroup).not.toHaveBeenCalled();
    expect(target).toMatchObject({
      isGroup: false,
      fallbackReason: "provider_phone_missing",
      fallbackPhones: [CREW_A, CREW_B],
    });
    expect(mockLoggerError).toHaveBeenCalledWith(
      "job_crew_group.provider_phone_missing",
      expect.objectContaining({ tenantId: TENANT }),
    );
  });

  it("falls back to 1:1 when every crew phone is the provider (dual-role)", async () => {
    const target = await ensureJobCrewGroup({
      tenantId: TENANT,
      bookingId: BOOKING,
      crewPhonesE164: [PROVIDER],
      createBody: "hi",
    });

    expect(mockCreateGroup).not.toHaveBeenCalled();
    expect(target).toMatchObject({
      isGroup: false,
      fallbackReason: "dual_role_same_phone",
    });
  });

  it("falls back to 1:1 when group create fails", async () => {
    mockCreateGroup.mockResolvedValueOnce({
      messageSid: "",
      status: "failed",
      error: "boom",
      groupId: null,
    });

    const target = await ensureJobCrewGroup({
      tenantId: TENANT,
      bookingId: BOOKING,
      crewPhonesE164: [CREW_A, CREW_B],
      createBody: "hi",
    });

    expect(target).toMatchObject({
      isGroup: false,
      fallbackReason: "group_create_failed",
      fallbackPhones: [CREW_A, CREW_B],
    });
  });
});
