import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  actor: { findUnique: vi.fn() },
  channelEndpoint: { findFirst: vi.fn() },
  conversation: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
  conversationParticipant: { findFirst: vi.fn(), create: vi.fn() },
}));
const mockGetSender = vi.hoisted(() => vi.fn());
const mockMergeFacts = vi.hoisted(() => vi.fn());
const mockLoadFacts = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/delivery/sms-sender", () => ({ getSmsSenderAddress: mockGetSender }));
vi.mock("@/lib/calendar/calendar-facts", () => ({
  mergeCollectedFacts: mockMergeFacts,
  loadCollectedFacts: mockLoadFacts,
}));

import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import {
  ensureDirectCustomerThread,
  findDirectThreadForCustomer,
} from "@/lib/delivery/direct-customer-thread";

const TENANT = "5a3e0000-0000-4000-8000-000000000003";
const OTHER_TENANT = "99999999-9999-4999-8999-999999999999";
const ACTOR = "22222222-2222-4222-8222-222222222222";
const SHARED = "+14041000005";
const CUSTOMER = "+14045550123";
const INPUT = { tenantId: TENANT, customerActorId: ACTOR, customerPhoneE164: CUSTOMER, leadId: "lead-1" };

beforeEach(() => {
  vi.clearAllMocks();
  mockGetSender.mockResolvedValue(SHARED);
  prismaMock.actor.findUnique.mockResolvedValue({ kind: "homeowner" });
  prismaMock.channelEndpoint.findFirst.mockResolvedValue(null);
  prismaMock.conversation.findUnique.mockResolvedValue(null);
  prismaMock.conversation.create.mockImplementation(({ data }) =>
    Promise.resolve({ id: "conv-new", tenantId: data.tenantId, mode: data.mode, active: true, linkedProviderProfileId: data.linkedProviderProfileId }),
  );
  prismaMock.conversationParticipant.findFirst.mockResolvedValue(null);
  mockMergeFacts.mockResolvedValue(undefined);
  mockLoadFacts.mockResolvedValue({});
});

describe("ensureDirectCustomerThread", () => {
  it("on the shared number: a house-tenant homeowner_dm linked to the provider, keyed with dmConversationSid", async () => {
    const result = await ensureDirectCustomerThread(INPUT);

    expect(result).toEqual({ ok: true, conversationId: "conv-new", fromPhoneE164: SHARED });
    expect(prismaMock.conversation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: VILLAGE_HOUSE_TENANT_ID,
          mode: "homeowner_dm",
          blooioSid: `${CUSTOMER}_${SHARED}`,
          linkedProviderProfileId: TENANT,
        }),
      }),
    );
    expect(prismaMock.conversationParticipant.create).toHaveBeenCalledWith({
      data: { conversationId: "conv-new", actorId: ACTOR, role: "homeowner", phoneE164: CUSTOMER },
    });
    expect(mockMergeFacts).toHaveBeenCalledWith("conv-new", {
      first_reply_direct: expect.objectContaining({ tenantId: TENANT, leadId: "lead-1", customerPhoneE164: CUSTOMER }),
    });
  });

  it("on a dedicated number the provider's tenant owns the thread", async () => {
    prismaMock.channelEndpoint.findFirst.mockResolvedValue({ id: "ep" });
    await ensureDirectCustomerThread(INPUT);
    expect(prismaMock.conversation.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ tenantId: TENANT }) }),
    );
  });

  it("reuses the customer's existing unlinked shared thread and links it", async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({
      id: "conv-old", tenantId: VILLAGE_HOUSE_TENANT_ID, mode: "homeowner_dm", active: true, linkedProviderProfileId: null,
    });
    prismaMock.conversationParticipant.findFirst.mockResolvedValue({ id: "p" });
    const result = await ensureDirectCustomerThread(INPUT);
    expect(result).toMatchObject({ ok: true, conversationId: "conv-old" });
    expect(prismaMock.conversation.update).toHaveBeenCalledWith({
      where: { id: "conv-old" },
      data: { active: true, linkedProviderProfileId: TENANT },
    });
    expect(prismaMock.conversation.create).not.toHaveBeenCalled();
  });

  it("never takes over a thread where Village's prospect agent talks to its own ad lead", async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({
      id: "conv-old", tenantId: VILLAGE_HOUSE_TENANT_ID, mode: "homeowner_dm", active: true, linkedProviderProfileId: null,
    });
    mockLoadFacts.mockResolvedValue({
      __first_session_meta_lead: { platform: "fb", adminAccountId: "acct-1", answers: [], mirrorProviderProfileId: TENANT },
    });
    await expect(ensureDirectCustomerThread(INPUT)).resolves.toEqual({
      ok: false,
      reason: "thread_is_village_prospect",
    });
    expect(prismaMock.conversation.update).not.toHaveBeenCalled();
    expect(mockMergeFacts).not.toHaveBeenCalled();
  });

  it("never takes over a thread linked to another business", async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({
      id: "conv-old", tenantId: VILLAGE_HOUSE_TENANT_ID, mode: "homeowner_dm", active: true, linkedProviderProfileId: OTHER_TENANT,
    });
    await expect(ensureDirectCustomerThread(INPUT)).resolves.toEqual({
      ok: false,
      reason: "thread_linked_to_other_provider",
    });
    expect(mockMergeFacts).not.toHaveBeenCalled();
  });

  it("skips customers the resolver would route to their own account", async () => {
    prismaMock.actor.findUnique.mockResolvedValue({ kind: "provider" });
    await expect(ensureDirectCustomerThread(INPUT)).resolves.toEqual({
      ok: false,
      reason: "customer_not_homeowner",
    });
  });
});

describe("findDirectThreadForCustomer", () => {
  it("finds the marked thread for this provider only", async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: "conv-1", linkedProviderProfileId: TENANT });
    mockLoadFacts.mockResolvedValue({
      first_reply_direct: { tenantId: TENANT, leadId: "lead-1", customerActorId: ACTOR, customerPhoneE164: CUSTOMER, startedAt: "t" },
    });
    await expect(findDirectThreadForCustomer({ tenantId: TENANT, customerPhoneE164: CUSTOMER })).resolves.toMatchObject({
      conversationId: "conv-1",
      marker: { leadId: "lead-1" },
    });
    await expect(findDirectThreadForCustomer({ tenantId: OTHER_TENANT, customerPhoneE164: CUSTOMER })).resolves.toBeNull();
  });
});
