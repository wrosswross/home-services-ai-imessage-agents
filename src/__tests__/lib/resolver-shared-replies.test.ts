// Replies to Resend-sent mail arrive at the shared replies@ inbox. The code in
// replies+{code}@ (or the provider who last emailed the sender) names the
// tenant for customers; providers are always routed by who they are.

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    suppression: { findFirst: vi.fn() },
    channelEndpoint: { findFirst: vi.fn() },
    actor: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
    crewMember: { findFirst: vi.fn() },
    providerParentLink: { findFirst: vi.fn() },
    emailReplyRoute: { findUnique: vi.fn(), findFirst: vi.fn() },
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

vi.mock("@/lib/identity/find-actor-by-email", () => ({
  findActorByEmail: vi.fn(),
}));

import { prisma } from "@/lib/prisma";
import { findActorByEmail } from "@/lib/identity/find-actor-by-email";
import { resolveContext, type InboundEvent } from "@/lib/resolver";
import { VILLAGE_HOUSE_TENANT_ID, VILLAGE_REPLIES_EMAIL } from "@/lib/constants";

const TENANT_A = "aaaaaaaa-0000-0000-0000-000000000000";

const REPLIES_EP = {
  id: "ep-replies",
  tenantId: VILLAGE_HOUSE_TENANT_ID,
  channel: "email",
  address: VILLAGE_REPLIES_EMAIL,
  purpose: "primary",
  isShared: true,
};

const CUSTOMER = {
  id: "cust-1",
  kind: "homeowner",
  tenantId: null,
  firstName: "Jane",
  lastName: "Doe",
};

const PROVIDER_A = {
  id: "prov-a",
  kind: "provider",
  tenantId: TENANT_A,
  firstName: "Alice",
  lastName: "Smith",
};

const ROUTE = {
  code: "k7f2qabc2345",
  tenantId: TENANT_A,
  kind: "calendar_invite",
  recipientEmail: "jane@example.com",
  conversationId: "cust-conv",
  customerActorId: null,
  bookingId: "booking-1",
  icsUid: "uid-1@mail.village.example.com",
};

function emailEvent(from: string, to: string[]): InboundEvent {
  return {
    channel: "email",
    fromEmail: from,
    fromDisplayName: null,
    toEmails: to,
    ccEmails: [],
    agentmailThreadId: "am-thread-1",
    agentmailMessageId: "am-msg-1",
    subject: "Accepted: Lawn visit",
    bodyText: "See you then",
    bodyHtml: null,
    inReplyTo: null,
    references: [],
    receivedAt: new Date(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.channelEndpoint.findFirst).mockImplementation((async ({
    where,
  }: {
    where: { address: string };
  }) => (where.address === VILLAGE_REPLIES_EMAIL ? REPLIES_EP : null)) as never);
  vi.mocked(prisma.suppression.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.crewMember.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.providerParentLink.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.conversation.findMany).mockResolvedValue([]);
  vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);
  vi.mocked(prisma.conversationParticipant.create).mockResolvedValue({} as never);
  vi.mocked(prisma.emailReplyRoute.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.emailReplyRoute.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.conversation.create).mockImplementation((async ({
    data,
  }: {
    data: { tenantId: string; mode: string };
  }) => ({
    id: "new-conv",
    tenantId: data.tenantId,
    mode: data.mode,
    scopedToProviderProfileId: null,
  })) as never);
});

/** conversation.findUnique: no conversation for the AgentMail thread; the route's conversation by id. */
function conversations(byId: Record<string, unknown>) {
  vi.mocked(prisma.conversation.findUnique).mockImplementation((async ({
    where,
  }: {
    where: { id?: string; agentmailThreadId?: string };
  }) => (where.id ? (byId[where.id] ?? null) : null)) as never);
}

describe("resolveContext — shared replies inbox", () => {
  it("matches replies+code@ to the shared endpoint", async () => {
    vi.mocked(findActorByEmail).mockResolvedValue(CUSTOMER as never);
    vi.mocked(prisma.emailReplyRoute.findUnique).mockResolvedValue(ROUTE as never);
    conversations({});
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      { actorId: CUSTOMER.id, role: "homeowner", actor: CUSTOMER },
    ] as never);

    await resolveContext(
      emailEvent("jane@example.com", [`replies+${ROUTE.code}@mail.village.example.com`]),
    );

    expect(prisma.channelEndpoint.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ address: VILLAGE_REPLIES_EMAIL }),
      }),
    );
  });

  it("puts a customer's reply in the provider's customer thread named by the code", async () => {
    vi.mocked(findActorByEmail).mockResolvedValue(CUSTOMER as never);
    vi.mocked(prisma.emailReplyRoute.findUnique).mockResolvedValue(ROUTE as never);
    conversations({
      "cust-conv": {
        id: "cust-conv",
        tenantId: TENANT_A,
        mode: "homeowner_dm",
        scopedToProviderProfileId: null,
        active: true,
        channels: ["email"],
        agentmailThreadId: null,
      },
    });
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      { actorId: CUSTOMER.id, role: "homeowner", actor: CUSTOMER },
    ] as never);

    const ctx = await resolveContext(
      emailEvent("jane@example.com", [`replies+${ROUTE.code}@mail.village.example.com`]),
    );

    expect(ctx?.tenantId).toBe(TENANT_A);
    expect(ctx?.conversationId).toBe("cust-conv");
    expect(ctx?.mode).toBe("homeowner_dm");
    expect(ctx?.role).toBe("homeowner");
    // Claimed for this AgentMail thread so later replies match directly.
    expect(prisma.conversation.update).toHaveBeenCalledWith({
      where: { id: "cust-conv" },
      data: { agentmailThreadId: "am-thread-1" },
    });
    expect(prisma.conversation.create).not.toHaveBeenCalled();
  });

  it("never pulls a customer into a provider's own chat, even if the code points there", async () => {
    vi.mocked(findActorByEmail).mockResolvedValue(CUSTOMER as never);
    vi.mocked(prisma.emailReplyRoute.findUnique).mockResolvedValue({
      ...ROUTE,
      conversationId: "provider-dm",
    } as never);
    conversations({
      "provider-dm": {
        id: "provider-dm",
        tenantId: TENANT_A,
        mode: "provider_dm",
        scopedToProviderProfileId: null,
        active: true,
        channels: ["sms"],
        agentmailThreadId: null,
      },
    });
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      { actorId: CUSTOMER.id, role: "homeowner", actor: CUSTOMER },
    ] as never);

    const ctx = await resolveContext(
      emailEvent("jane@example.com", [`replies+${ROUTE.code}@mail.village.example.com`]),
    );

    expect(ctx?.conversationId).toBe("new-conv");
    expect(ctx?.tenantId).toBe(TENANT_A);
    expect(prisma.conversation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: TENANT_A,
          mode: "homeowner_dm",
          linkedProviderProfileId: TENANT_A,
        }),
      }),
    );
  });

  it("falls back to the provider who last emailed this sender when the code is missing", async () => {
    vi.mocked(findActorByEmail).mockResolvedValue(CUSTOMER as never);
    vi.mocked(prisma.emailReplyRoute.findFirst).mockResolvedValue({
      ...ROUTE,
      conversationId: null,
    } as never);
    conversations({});
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      { actorId: CUSTOMER.id, role: "homeowner", actor: CUSTOMER },
    ] as never);

    const ctx = await resolveContext(emailEvent("Jane@Example.com", [VILLAGE_REPLIES_EMAIL]));

    expect(ctx?.tenantId).toBe(TENANT_A);
    expect(prisma.emailReplyRoute.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ recipientEmail: "jane@example.com" }),
      }),
    );
  });

  it("routes a provider replying to their welcome email to their own Vinny chat", async () => {
    vi.mocked(findActorByEmail).mockResolvedValue(PROVIDER_A as never);
    vi.mocked(prisma.emailReplyRoute.findUnique).mockResolvedValue({
      ...ROUTE,
      kind: "welcome",
      conversationId: null,
    } as never);
    conversations({});
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      { actorId: PROVIDER_A.id, role: "provider", actor: PROVIDER_A },
    ] as never);

    const ctx = await resolveContext(
      emailEvent("alice@example.com", [`replies+${ROUTE.code}@mail.village.example.com`]),
    );

    expect(ctx?.tenantId).toBe(TENANT_A);
    expect(ctx?.mode).toBe("provider_dm");
    expect(ctx?.role).toBe("provider");
  });

  it("keeps an unknown sender with no route on Village's own intake", async () => {
    vi.mocked(findActorByEmail).mockResolvedValue(null);
    vi.mocked(prisma.actor.create).mockResolvedValue({
      id: "new-homeowner",
      kind: "homeowner",
      tenantId: null,
      firstName: null,
      lastName: null,
    } as never);
    conversations({});
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      {
        actorId: "new-homeowner",
        role: "homeowner",
        actor: { firstName: null, lastName: null },
      },
    ] as never);

    const ctx = await resolveContext(emailEvent("stranger@example.com", [VILLAGE_REPLIES_EMAIL]));

    expect(ctx?.tenantId).toBe(VILLAGE_HOUSE_TENANT_ID);
    expect(prisma.conversation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ linkedProviderProfileId: null }),
      }),
    );
  });
});
