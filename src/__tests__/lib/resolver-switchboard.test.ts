// Shared-switchboard sender-based tenant resolution tests.
// Mocks Prisma the same way as resolver.test.ts; no live DB.

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    suppression: { findFirst: vi.fn() },
    channelEndpoint: { findFirst: vi.fn() },
    actor: { findUnique: vi.fn(), create: vi.fn() },
    crewMember: { findFirst: vi.fn() },
    providerParentLink: { findFirst: vi.fn() },
    conversation: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    conversationParticipant: { findMany: vi.fn(), create: vi.fn() },
  },
}));

import { prisma } from "@/lib/prisma";
import { resolveContext } from "@/lib/resolver";
import type { InboundEvent } from "@/lib/resolver";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";

const TENANT_A = "aaaaaaaa-0000-0000-0000-000000000000";
const TENANT_B = "bbbbbbbb-0000-0000-0000-000000000000";
const TENANT_X = "xxxxxxxx-0000-0000-0000-000000000000";

const PROVIDER_A = {
  id: "provider-a",
  kind: "provider",
  tenantId: TENANT_A,
  firstName: "Alice",
  lastName: "Provider",
};
const CREW_X = {
  id: "crew-x",
  kind: "crew",
  tenantId: null,
  firstName: "Charlie",
  lastName: "Crew",
};

const SHARED_EP = {
  id: "ep-shared",
  tenantId: VILLAGE_HOUSE_TENANT_ID,
  channel: "sms",
  address: "+15550009999",
  purpose: "primary",
  isShared: true,
};

const DEDICATED_B = {
  id: "ep-b",
  tenantId: TENANT_B,
  channel: "sms",
  address: "+15550002222",
  purpose: "primary",
  isShared: false,
};

function participantOf(
  a: {
    id: string;
    kind: string;
    tenantId: string | null;
    firstName: string | null;
    lastName: string | null;
  },
  roleOverride?: string,
) {
  const roleMap: Record<string, string> = {
    provider: "provider",
    homeowner: "homeowner",
    crew: "crew",
    parent: "parent",
  };
  return {
    actorId: a.id,
    role: roleOverride ?? roleMap[a.kind] ?? "homeowner",
    actor: { firstName: a.firstName, lastName: a.lastName },
  };
}

function smsEvent(from: string, to: string, sid = "conv-sid-1"): InboundEvent {
  return {
    channel: "sms",
    fromPhoneE164: from,
    toPhoneE164: to,
    blooioMessageSid: "msg-1",
    blooioConversationSid: sid,
    body: "hello",
    receivedAt: new Date(),
  };
}

function setupNoSuppression() {
  vi.mocked(prisma.suppression.findFirst).mockResolvedValue(null);
}

function setupNewConversation() {
  vi.mocked(prisma.conversation.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.conversation.findMany).mockResolvedValue([]);
  vi.mocked(prisma.conversation.create).mockImplementation(
    (async ({ data }: { data: { tenantId: string; mode: string } }) => ({
      id: "new-conv",
      tenantId: data.tenantId,
      mode: data.mode,
      scopedToProviderProfileId: null,
    })) as never,
  );
  vi.mocked(prisma.conversationParticipant.create).mockResolvedValue({} as never);
  vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.crewMember.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.providerParentLink.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.conversation.findMany).mockResolvedValue([]);
});

describe("resolveContext — shared switchboard", () => {
  it("shared endpoint + provider from another tenant → provider_dm under sender tenant", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(SHARED_EP as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(PROVIDER_A as never);
    setupNewConversation();
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      participantOf(PROVIDER_A),
    ] as never);

    const ctx = await resolveContext(
      smsEvent("+14045550101", SHARED_EP.address, "+14045550101_+15550009999"),
    );

    expect(ctx).not.toBeNull();
    expect(ctx!.mode).toBe("provider_dm");
    expect(ctx!.tenantId).toBe(TENANT_A);
    expect(ctx!.role).toBe("provider");
    expect(vi.mocked(prisma.conversation.create)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: TENANT_A,
          mode: "provider_dm",
        }),
      }),
    );
  });

  it("shared endpoint + unknown sender → homeowner_dm under house tenant, linkedProviderProfileId null", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(SHARED_EP as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(null);
    const newActor = {
      id: "new-hw",
      kind: "homeowner",
      tenantId: null,
      firstName: null,
      lastName: null,
    };
    vi.mocked(prisma.actor.create).mockResolvedValue(newActor as never);
    setupNewConversation();
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      participantOf(newActor),
    ] as never);

    const ctx = await resolveContext(
      smsEvent("+14045550505", SHARED_EP.address),
    );

    expect(ctx).not.toBeNull();
    expect(ctx!.mode).toBe("homeowner_dm");
    expect(ctx!.tenantId).toBe(VILLAGE_HOUSE_TENANT_ID);
    expect(vi.mocked(prisma.actor.create)).toHaveBeenCalledOnce();
    expect(vi.mocked(prisma.conversation.create)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: VILLAGE_HOUSE_TENANT_ID,
          mode: "homeowner_dm",
          linkedProviderProfileId: null,
        }),
      }),
    );
  });

  it("dedicated endpoint + provider from another tenant → homeowner_dm under endpoint tenant (firewall intact)", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(DEDICATED_B as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(PROVIDER_A as never);
    setupNewConversation();
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      participantOf(PROVIDER_A, "homeowner"),
    ] as never);

    const ctx = await resolveContext(
      smsEvent("+14045550101", DEDICATED_B.address),
    );

    expect(ctx).not.toBeNull();
    expect(ctx!.mode).toBe("homeowner_dm");
    expect(ctx!.tenantId).toBe(TENANT_B);
    expect(vi.mocked(prisma.conversation.create)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: TENANT_B,
          mode: "homeowner_dm",
        }),
      }),
    );
  });

  it("shared endpoint + crew with active membership in tenant X → crew_dm under tenant X", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(SHARED_EP as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(CREW_X as never);
    vi.mocked(prisma.crewMember.findFirst).mockResolvedValue({
      tenantId: TENANT_X,
      id: "cm-x",
    } as never);
    setupNewConversation();
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      participantOf(CREW_X),
    ] as never);

    const ctx = await resolveContext(
      smsEvent("+14045550202", SHARED_EP.address),
    );

    expect(ctx).not.toBeNull();
    expect(ctx!.mode).toBe("crew_dm");
    expect(ctx!.tenantId).toBe(TENANT_X);
    expect(ctx!.role).toBe("crew");
    expect(vi.mocked(prisma.conversation.create)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: TENANT_X,
          mode: "crew_dm",
        }),
      }),
    );
  });

  // A customer_group is provider-owned by construction (see
  // src/lib/delivery/customer-provider-group.ts), but a homeowner sender on the
  // shared number always derives the house tenant. Before the group carve-out in
  // resolveContext this combination threw the shared-endpoint SAFETY assertion,
  // so every customer reply in a quote/invoice group blew up.
  it("shared endpoint + homeowner replying in a provider-owned customer_group → keeps provider tenant", async () => {
    const HOMEOWNER = {
      id: "homeowner-1",
      kind: "homeowner",
      tenantId: null,
      firstName: "Ava",
      lastName: "Patel",
    };
    const groupConversation = {
      id: "conv-group",
      tenantId: TENANT_A,
      mode: "customer_group" as const,
      scopedToProviderProfileId: null,
    };

    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(SHARED_EP as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(HOMEOWNER as never);
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue(groupConversation as never);
    vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      participantOf(HOMEOWNER),
      participantOf(PROVIDER_A),
    ] as never);

    const ctx = await resolveContext(
      smsEvent("+17701000003", SHARED_EP.address, "group:grp-1"),
    );

    expect(ctx).not.toBeNull();
    expect(ctx!.mode).toBe("customer_group");
    expect(ctx!.tenantId).toBe(TENANT_A);
    expect(ctx!.role).toBe("homeowner");
    expect(vi.mocked(prisma.conversation.create)).not.toHaveBeenCalled();
  });

  it("adoption fallback: SID miss + synthetic provider-dm conversation → adopt, no create", async () => {
    const inboundSid = "+14045550101_+15550009999";
    const existing = {
      id: "conv-synthetic",
      tenantId: TENANT_A,
      mode: "provider_dm" as const,
      scopedToProviderProfileId: null,
      blooioSid: `provider-dm:${TENANT_A}:${PROVIDER_A.id}`,
    };

    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(SHARED_EP as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(PROVIDER_A as never);
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.conversation.findMany).mockResolvedValue([existing] as never);
    vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      participantOf(PROVIDER_A),
    ] as never);

    const ctx = await resolveContext(
      smsEvent("+14045550101", SHARED_EP.address, inboundSid),
    );

    expect(ctx).not.toBeNull();
    expect(ctx!.conversationId).toBe("conv-synthetic");
    expect(ctx!.mode).toBe("provider_dm");
    expect(ctx!.tenantId).toBe(TENANT_A);
    expect(vi.mocked(prisma.conversation.create)).not.toHaveBeenCalled();
    expect(vi.mocked(prisma.conversation.update)).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "conv-synthetic" },
        data: { blooioSid: inboundSid },
      }),
    );
  });

  it("pins a provider-phone reply onto an existing homeowner_dm instead of a new provider_dm", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(SHARED_EP as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(PROVIDER_A as never);
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.conversation.findFirst).mockResolvedValue({
      id: "homeowner-conv",
      tenantId: TENANT_A,
      mode: "homeowner_dm",
      scopedToProviderProfileId: null,
      blooioSid: "pending-customer-group:x",
    } as never);
    vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      participantOf(PROVIDER_A, "homeowner"),
    ] as never);

    const inboundSid = "+14045550101_+15550009999";
    const ctx = await resolveContext(
      smsEvent("+14045550101", SHARED_EP.address, inboundSid),
    );

    expect(ctx).not.toBeNull();
    expect(ctx!.conversationId).toBe("homeowner-conv");
    expect(ctx!.mode).toBe("homeowner_dm");
    expect(vi.mocked(prisma.conversation.create)).not.toHaveBeenCalled();
  });
});

describe("resolveContext — the sender's account changed", () => {
  // No live customer thread to pin onto (an earlier test leaves one mocked).
  beforeEach(() => vi.mocked(prisma.conversation.findFirst).mockResolvedValue(null));

  it("a prospect who just signed up by text gets a new provider thread, not a crash", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(SHARED_EP as never);
    setupNoSuppression();
    // Promoted at signup: same phone, now a provider for TENANT_A.
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(PROVIDER_A as never);
    setupNewConversation();
    // The signup chat on the house tenant still owns the phone's thread key.
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue({
      id: "signup-thread",
      tenantId: VILLAGE_HOUSE_TENANT_ID,
      mode: "homeowner_dm",
      scopedToProviderProfileId: null,
    } as never);
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      participantOf(PROVIDER_A),
    ] as never);

    const sid = "+14045550101_+15550009999";
    const ctx = await resolveContext(smsEvent("+14045550101", SHARED_EP.address, sid));

    expect(ctx).not.toBeNull();
    expect(ctx!.tenantId).toBe(TENANT_A);
    expect(ctx!.mode).toBe("provider_dm");
    expect(ctx!.conversationId).toBe("new-conv");
    // The signup thread keeps its history but gives up the key.
    expect(vi.mocked(prisma.conversation.update)).toHaveBeenCalledWith({
      where: { id: "signup-thread" },
      data: { blooioSid: expect.stringMatching(/^\+14045550101_\+15550009999:retired:\d+$/), active: false },
    });
    expect(vi.mocked(prisma.conversation.create)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ tenantId: TENANT_A, mode: "provider_dm", blooioSid: sid }),
      }),
    );
  });

  it("keeps a thread that already belongs to the sender's account", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(SHARED_EP as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(PROVIDER_A as never);
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue({
      id: "provider-thread",
      tenantId: TENANT_A,
      mode: "provider_dm",
      scopedToProviderProfileId: null,
    } as never);
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      participantOf(PROVIDER_A),
    ] as never);

    const ctx = await resolveContext(
      smsEvent("+14045550101", SHARED_EP.address, "+14045550101_+15550009999"),
    );

    expect(ctx!.conversationId).toBe("provider-thread");
    // Only the usual lastInboundAt touch, never a retired key.
    expect(vi.mocked(prisma.conversation.update)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(prisma.conversation.update)).toHaveBeenCalledWith({
      where: { id: "provider-thread" },
      data: { lastInboundAt: expect.any(Date) },
    });
    expect(vi.mocked(prisma.conversation.create)).not.toHaveBeenCalled();
  });
});
