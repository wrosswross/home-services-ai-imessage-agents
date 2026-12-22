// Resolver tests use mocked Prisma; no live DB required.
// All mock return values are cast `as never` because Prisma client types are
// wider than the minimal fixture objects we need; the resolver only reads the
// fields the mocks supply.

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    suppression: { findFirst: vi.fn() },
    channelEndpoint: { findFirst: vi.fn() },
    actor: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    crewMember: { findFirst: vi.fn() },
    providerParentLink: { findFirst: vi.fn() },
    conversation: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    conversationParticipant: { findMany: vi.fn(), create: vi.fn() },
  },
}));

import { prisma } from "@/lib/prisma";
import { resolveAppSessionContext, resolveContext } from "@/lib/resolver";
import type { InboundEvent } from "@/lib/resolver";

// ─── Fixture data ─────────────────────────────────────────────────────────────

const TENANT_A = "aaaaaaaa-0000-0000-0000-000000000000";
const TENANT_B = "bbbbbbbb-0000-0000-0000-000000000000";

const PROVIDER_A = { id: "provider-a", kind: "provider", tenantId: TENANT_A, firstName: "Alice", lastName: "Provider" };
const PROVIDER_B = { id: "provider-b", kind: "provider", tenantId: TENANT_B, firstName: "Eve", lastName: "Other" };
const HOMEOWNER   = { id: "homeowner-1", kind: "homeowner", tenantId: null,    firstName: "Bob",   lastName: "Owner"    };
const CREW_A      = { id: "crew-a",      kind: "crew",      tenantId: TENANT_A, firstName: "Charlie", lastName: "Crew" };
const PARENT_A    = { id: "parent-a",    kind: "parent",    tenantId: null,    firstName: "Diana", lastName: "Parent"  };

const EP_A_PRIMARY  = { id: "ep-a",  tenantId: TENANT_A, channel: "sms", address: "+15550001111", purpose: "primary"         };
const EP_B_PRIMARY  = { id: "ep-b",  tenantId: TENANT_B, channel: "sms", address: "+15550002222", purpose: "primary"         };
const EP_A_INTERNAL = { id: "ep-ai", tenantId: TENANT_A, channel: "sms", address: "+15550003333", purpose: "team_internal"   };
const EP_A_INTAKE   = { id: "ep-ah", tenantId: TENANT_A, channel: "sms", address: "+15550004444", purpose: "homeowner_intake" };

const CONV_A = { id: "conv-a", tenantId: TENANT_A, mode: "provider_dm",  scopedToProviderProfileId: null };

function participantOf(
  a: { id: string; kind: string; tenantId: string | null; firstName: string | null; lastName: string | null },
  roleOverride?: string,
) {
  const roleMap: Record<string, string> = {
    provider: "provider", homeowner: "homeowner", crew: "crew", parent: "parent",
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

/** A Blooio group SMS reply; blooioConversationSid must carry the "group:" prefix
 *  for resolveContext to treat this as a group conversation (see determineMode). */
function groupSmsEvent(
  from: string,
  to: string,
  groupId: string,
  groupParticipants: Array<{ identifier?: string; name?: string | null }>,
): InboundEvent {
  return {
    channel: "sms",
    fromPhoneE164: from,
    toPhoneE164: to,
    blooioMessageSid: "msg-group-1",
    blooioConversationSid: `group:${groupId}`,
    body: "on my way",
    receivedAt: new Date(),
    groupParticipants,
  };
}

function setupNoSuppression() {
  vi.mocked(prisma.suppression.findFirst).mockResolvedValue(null);
}

function setupNewConversation(tenantId: string, mode: string) {
  vi.mocked(prisma.conversation.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.conversation.create).mockResolvedValue({
    id: "new-conv", tenantId, mode, scopedToProviderProfileId: null,
  } as never);
  vi.mocked(prisma.conversationParticipant.create).mockResolvedValue({} as never);
  vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.crewMember.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.providerParentLink.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.actor.findFirst).mockResolvedValue(null);
});

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("resolveContext", () => {
  it("1. Provider A texting tenant A → provider_dm, tenantId === TENANT_A", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_A_PRIMARY as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(PROVIDER_A as never);
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue(CONV_A as never);
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([participantOf(PROVIDER_A)] as never);
    vi.mocked(prisma.crewMember.findFirst).mockResolvedValue({ tenantId: TENANT_A } as never);
    vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);

    const ctx = await resolveContext(smsEvent("+14045550101", EP_A_PRIMARY.address));

    expect(ctx).not.toBeNull();
    expect(ctx!.mode).toBe("provider_dm");
    expect(ctx!.tenantId).toBe(TENANT_A);
    expect(ctx!.role).toBe("provider");
  });

  it("2. Provider A texting tenant B number → homeowner_dm (NOT provider_dm)", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_B_PRIMARY as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(PROVIDER_A as never);
    setupNewConversation(TENANT_B, "homeowner_dm");
    // Provider from TENANT_A is treated as homeowner in TENANT_B's conversation.
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([participantOf(PROVIDER_A, "homeowner")] as never);

    const ctx = await resolveContext(smsEvent("+14045550101", EP_B_PRIMARY.address));

    expect(ctx).not.toBeNull();
    expect(ctx!.mode).toBe("homeowner_dm");
    expect(ctx!.tenantId).toBe(TENANT_B);
  });

  it("3. Crew of tenant A texting tenant A endpoint → crew_dm", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_A_PRIMARY as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(CREW_A as never);
    setupNewConversation(TENANT_A, "crew_dm");
    vi.mocked(prisma.crewMember.findFirst).mockResolvedValue({ tenantId: TENANT_A } as never);
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([participantOf(CREW_A)] as never);

    const ctx = await resolveContext(smsEvent("+14045550202", EP_A_PRIMARY.address));

    expect(ctx).not.toBeNull();
    expect(ctx!.mode).toBe("crew_dm");
    expect(ctx!.role).toBe("crew");
  });

  it("4. Crew of tenant A texting tenant B → NOT crew_dm", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_B_PRIMARY as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(CREW_A as never);
    setupNewConversation(TENANT_B, "homeowner_dm");
    vi.mocked(prisma.crewMember.findFirst).mockResolvedValue(null);
    // Crew member from TENANT_A is treated as homeowner in TENANT_B's conversation.
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([participantOf(CREW_A, "homeowner")] as never);

    const ctx = await resolveContext(smsEvent("+14045550202", EP_B_PRIMARY.address));

    expect(ctx).not.toBeNull();
    expect(ctx!.mode).not.toBe("crew_dm");
    expect(ctx!.tenantId).toBe(TENANT_B);
  });

  it("5. Parent linked to TENANT_A provider texting TENANT_A → parent_dm with scopedToProviderProfileId", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_A_PRIMARY as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(PARENT_A as never);
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.providerParentLink.findFirst).mockResolvedValue({ providerProfileId: TENANT_A } as never);
    vi.mocked(prisma.conversation.create).mockResolvedValue({
      id: "conv-parent", tenantId: TENANT_A, mode: "parent_dm", scopedToProviderProfileId: TENANT_A,
    } as never);
    vi.mocked(prisma.conversationParticipant.create).mockResolvedValue({} as never);
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([participantOf(PARENT_A)] as never);
    vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);

    const ctx = await resolveContext(smsEvent("+14045550303", EP_A_PRIMARY.address));

    expect(ctx).not.toBeNull();
    expect(ctx!.mode).toBe("parent_dm");
    expect(ctx!.scopedToProviderProfileId).toBe(TENANT_A);
    expect(ctx!.role).toBe("parent");
  });

  it("6. Parent texting tenant B (no link there) → NOT parent_dm", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_B_PRIMARY as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(PARENT_A as never);
    setupNewConversation(TENANT_B, "homeowner_dm");
    // Link exists but for TENANT_A, not TENANT_B.
    vi.mocked(prisma.providerParentLink.findFirst).mockResolvedValue({ providerProfileId: TENANT_A } as never);
    // Parent from TENANT_A's link is treated as homeowner in TENANT_B's conversation.
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([participantOf(PARENT_A, "homeowner")] as never);

    const ctx = await resolveContext(smsEvent("+14045550303", EP_B_PRIMARY.address));

    expect(ctx).not.toBeNull();
    expect(ctx!.mode).not.toBe("parent_dm");
  });

  it("7. Known homeowner → existing conversation reused (create not called)", async () => {
    const existingConv = { id: "conv-existing", tenantId: TENANT_A, mode: "homeowner_dm", scopedToProviderProfileId: null };
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_A_PRIMARY as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(HOMEOWNER as never);
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue(existingConv as never);
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([participantOf(HOMEOWNER)] as never);
    vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);

    const ctx = await resolveContext(smsEvent("+14045550404", EP_A_PRIMARY.address));

    expect(ctx).not.toBeNull();
    expect(ctx!.conversationId).toBe("conv-existing");
    expect(vi.mocked(prisma.conversation.create)).not.toHaveBeenCalled();
  });

  it("8. Unknown sender to primary endpoint → creates new homeowner Actor + homeowner_dm", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_A_PRIMARY as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(null);
    const newActor = { id: "new-hw", kind: "homeowner", tenantId: null, firstName: null, lastName: null };
    vi.mocked(prisma.actor.create).mockResolvedValue(newActor as never);
    setupNewConversation(TENANT_A, "homeowner_dm");
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([participantOf({ ...newActor, firstName: null, lastName: null })] as never);

    const ctx = await resolveContext(smsEvent("+14045550505", EP_A_PRIMARY.address));

    expect(ctx).not.toBeNull();
    expect(ctx!.mode).toBe("homeowner_dm");
    expect(vi.mocked(prisma.actor.create)).toHaveBeenCalledOnce();
    expect(vi.mocked(prisma.conversation.create)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          linkedProviderProfileId: TENANT_A,
        }),
      }),
    );
  });

  it("9. Unknown sender to team_internal endpoint → returns null", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_A_INTERNAL as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(null);

    const ctx = await resolveContext(smsEvent("+14045550606", EP_A_INTERNAL.address));

    expect(ctx).toBeNull();
  });

  it("10. Email on existing thread → returns existing Conversation (create not called)", async () => {
    const emailEp = { id: "ep-email", tenantId: TENANT_A, channel: "email", address: "hello@tenant-a.example.com", purpose: "primary" };
    const emailConv = { id: "conv-email", tenantId: TENANT_A, mode: "homeowner_dm", scopedToProviderProfileId: null };
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(emailEp as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(HOMEOWNER as never);
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue(emailConv as never);
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([participantOf(HOMEOWNER)] as never);
    vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);

    const event: InboundEvent = {
      channel: "email",
      fromEmail: "bob@example.com",
      fromDisplayName: "Bob",
      toEmails: ["hello@tenant-a.example.com"],
      ccEmails: [],
      agentmailThreadId: "thread-123",
      agentmailMessageId: "msg-123",
      subject: "Re: service",
      bodyText: "Thanks",
      bodyHtml: null,
      inReplyTo: "orig",
      references: [],
      receivedAt: new Date(),
    };

    const ctx = await resolveContext(event);

    expect(ctx).not.toBeNull();
    expect(ctx!.conversationId).toBe("conv-email");
    expect(vi.mocked(prisma.conversation.create)).not.toHaveBeenCalled();
  });

  it("11b. Mixed-case provider email reply → provider_dm (case-insensitive heal)", async () => {
    const emailEp = {
      id: "ep-email",
      tenantId: TENANT_A,
      channel: "email",
      address: "hello@tenant-a.example.com",
      purpose: "primary",
      isShared: false,
    };
    const mixedCaseProvider = {
      ...PROVIDER_A,
      email: "Alice.Provider@Example.COM",
    };
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(emailEp as never);
    setupNoSuppression();
    // Exact normalized miss, then insensitive hit + heal.
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.actor.findFirst).mockResolvedValue(mixedCaseProvider as never);
    vi.mocked(prisma.actor.update).mockResolvedValue(mixedCaseProvider as never);
    setupNewConversation(TENANT_A, "provider_dm");
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      participantOf(PROVIDER_A),
    ] as never);

    const event: InboundEvent = {
      channel: "email",
      fromEmail: "alice.provider@example.com",
      fromDisplayName: "Alice",
      toEmails: ["hello@tenant-a.example.com"],
      ccEmails: [],
      agentmailThreadId: "thread-digest",
      agentmailMessageId: "msg-digest",
      subject: "Re: Village Daily Brief",
      bodyText: "what is my new message",
      bodyHtml: null,
      inReplyTo: null,
      references: [],
      receivedAt: new Date(),
    };

    const ctx = await resolveContext(event);

    expect(ctx).not.toBeNull();
    expect(ctx!.mode).toBe("provider_dm");
    expect(ctx!.role).toBe("provider");
    expect(ctx!.tenantId).toBe(TENANT_A);
    expect(vi.mocked(prisma.actor.update)).toHaveBeenCalledWith({
      where: { id: PROVIDER_A.id },
      data: { email: "alice.provider@example.com" },
    });
  });

  it("11. Email with no matching thread → creates new Conversation", async () => {
    const emailEp = { id: "ep-email", tenantId: TENANT_A, channel: "email", address: "hello@tenant-a.example.com", purpose: "primary" };
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(emailEp as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(HOMEOWNER as never);
    setupNewConversation(TENANT_A, "homeowner_dm");
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([participantOf(HOMEOWNER)] as never);

    const event: InboundEvent = {
      channel: "email",
      fromEmail: "bob@example.com",
      fromDisplayName: null,
      toEmails: ["hello@tenant-a.example.com"],
      ccEmails: [],
      agentmailThreadId: "thread-new",
      agentmailMessageId: "msg-new",
      subject: "Hello",
      bodyText: "Hi",
      bodyHtml: null,
      inReplyTo: null,
      references: [],
      receivedAt: new Date(),
    };

    const ctx = await resolveContext(event);

    expect(ctx).not.toBeNull();
    expect(vi.mocked(prisma.conversation.create)).toHaveBeenCalledOnce();
    expect(vi.mocked(prisma.conversation.create)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          linkedProviderProfileId: TENANT_A,
        }),
      }),
    );
  });

  it("11b. New homeowner_dm on homeowner_intake endpoint links the provider profile", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_A_INTAKE as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(HOMEOWNER as never);
    setupNewConversation(TENANT_A, "homeowner_dm");
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([participantOf(HOMEOWNER)] as never);

    const ctx = await resolveContext(smsEvent("+14045559999", EP_A_INTAKE.address));

    expect(ctx).not.toBeNull();
    expect(vi.mocked(prisma.conversation.create)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          linkedProviderProfileId: TENANT_A,
        }),
      }),
    );
  });

  it("12. Suppressed sender → returns null", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_A_PRIMARY as never);
    vi.mocked(prisma.suppression.findFirst).mockResolvedValue({ id: "sup-1" } as never);

    const ctx = await resolveContext(smsEvent("+14045550707", EP_A_PRIMARY.address));

    expect(ctx).toBeNull();
  });

  it("13. Returned Ctx is frozen (Object.isFrozen)", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_A_PRIMARY as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(HOMEOWNER as never);
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue({ id: "conv-f", tenantId: TENANT_A, mode: "homeowner_dm", scopedToProviderProfileId: null } as never);
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([participantOf(HOMEOWNER)] as never);
    vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);

    const ctx = await resolveContext(smsEvent("+14045550808", EP_A_PRIMARY.address));

    expect(ctx).not.toBeNull();
    expect(Object.isFrozen(ctx)).toBe(true);
    expect(Object.isFrozen(ctx!.participants)).toBe(true);
  });

  it("15. Reply to the waitlist welcome inbox → isWaitlist=true, homeowner_dm", async () => {
    // A not-yet-onboarded provider replies to welcome@mail.village.example.com.
    // The endpoint belongs to the Village house tenant. There is no Actor yet,
    // so a homeowner Actor is created and the conversation mode is homeowner_dm,
    // but the isWaitlist flag must be set so the waitlist agent handles it.
    const HOUSE_TENANT = "00000000-0000-0000-0000-000000000000";
    const welcomeEp = {
      id: "ep-welcome",
      tenantId: HOUSE_TENANT,
      channel: "email",
      address: "welcome@mail.village.example.com",
      purpose: "primary",
    };
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(welcomeEp as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(null);
    const newActor = { id: "new-provider-hw", kind: "homeowner", tenantId: null, firstName: null, lastName: null };
    vi.mocked(prisma.actor.create).mockResolvedValue(newActor as never);
    setupNewConversation(HOUSE_TENANT, "homeowner_dm");
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([participantOf(newActor)] as never);

    const event: InboundEvent = {
      channel: "email",
      fromEmail: "avery@village.example.com",
      fromDisplayName: "Avery Hollis",
      toEmails: ["welcome@mail.village.example.com"],
      ccEmails: [],
      agentmailThreadId: "thread-welcome-reply",
      agentmailMessageId: "msg-welcome-reply",
      subject: "Re: Village - Welcome",
      bodyText: "When will the waitlist be done?",
      bodyHtml: null,
      inReplyTo: "orig-welcome",
      references: [],
      receivedAt: new Date(),
    };

    const ctx = await resolveContext(event);

    expect(ctx).not.toBeNull();
    expect(ctx!.mode).toBe("homeowner_dm");
    expect(ctx!.isWaitlist).toBe(true);
  });

  it("16. Reply to a normal tenant inbox is NOT flagged as waitlist", async () => {
    const emailEp = { id: "ep-email", tenantId: TENANT_A, channel: "email", address: "hello@tenant-a.example.com", purpose: "primary" };
    const emailConv = { id: "conv-email", tenantId: TENANT_A, mode: "homeowner_dm", scopedToProviderProfileId: null };
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(emailEp as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(HOMEOWNER as never);
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue(emailConv as never);
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([participantOf(HOMEOWNER)] as never);
    vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);

    const event: InboundEvent = {
      channel: "email",
      fromEmail: "bob@example.com",
      fromDisplayName: "Bob",
      toEmails: ["hello@tenant-a.example.com"],
      ccEmails: [],
      agentmailThreadId: "thread-123",
      agentmailMessageId: "msg-123",
      subject: "Re: service",
      bodyText: "Thanks",
      bodyHtml: null,
      inReplyTo: "orig",
      references: [],
      receivedAt: new Date(),
    };

    const ctx = await resolveContext(event);

    expect(ctx).not.toBeNull();
    expect(ctx!.isWaitlist).toBeUndefined();
  });

  it("14. Cross-tenant provider actor triggers SAFETY assertion (does not silently pass)", async () => {
    // PROVIDER_A has tenantId = TENANT_A but endpoint is TENANT_A.
    // We simulate a bug: the DB returned an actor whose tenantId is TENANT_B
    // but the conversation claims tenantId TENANT_A.
    const wrongTenantProvider = { ...PROVIDER_A, tenantId: TENANT_B };
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_A_PRIMARY as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(wrongTenantProvider as never);
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue(CONV_A as never);
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([participantOf(wrongTenantProvider)] as never);
    vi.mocked(prisma.crewMember.findFirst).mockResolvedValue({ tenantId: TENANT_A } as never);
    vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);

    // The safety assertion must throw. NOT return null.
    await expect(
      resolveContext(smsEvent("+14045550909", EP_A_PRIMARY.address)),
    ).rejects.toThrow(/SAFETY/);
  });
});

// ─── Group crew-reply attribution ──────────────────────────────────
//
// A job-assignment dispatch texts the provider + crew member together as a
// Blooio group (see village's assignCrewToBooking → buildCrewNotifyRecipients,
// which always includes the provider's phone when known "so the assignment
// lands in a shared thread, not a 1:1 dead-end"). When the crew member replies
// to that group, determineMode() must classify it as team_group so the reply
// lands under the provider's Crew inbox filter (CREW_MODES = [crew_dm,
// team_group] in src/lib/inbox/queries.ts): not customer_group.
describe("resolveContext — group mode detection for crew replies", () => {
  const PROVIDER_PHONE = "+14045550100";
  const CREW_PHONE = "+14045550202";
  const VILLAGE_NUMBER = EP_A_PRIMARY.address;

  function mockActorsByPhone(byPhone: Record<string, unknown>) {
    vi.mocked(prisma.actor.findUnique).mockImplementation(
      (async ({ where }: { where: { phoneE164?: string } }) =>
        (where.phoneE164 ? byPhone[where.phoneE164] ?? null : null)) as never,
    );
  }

  function mockGroupConversationCreate() {
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.conversation.create).mockImplementation(
      (async ({ data }: { data: { tenantId: string; mode: string } }) => ({
        id: "new-group-conv",
        tenantId: data.tenantId,
        mode: data.mode,
        scopedToProviderProfileId: null,
      })) as never,
    );
    vi.mocked(prisma.conversationParticipant.create).mockResolvedValue({} as never);
    vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);
  }

  it("crew reply in a provider+crew group → team_group, role crew", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_A_PRIMARY as never);
    setupNoSuppression();
    mockActorsByPhone({
      [CREW_PHONE]: CREW_A,
      [PROVIDER_PHONE]: PROVIDER_A,
    });
    mockGroupConversationCreate();
    // The crew actor IS registered for this tenant (emitCrewDispatched already ran).
    vi.mocked(prisma.crewMember.findFirst).mockResolvedValue({ id: "cm-1" } as never);
    // Mirror the real "add sender as first participant" write: the role
    // actually persisted is whatever senderRoleFromMode(conversation.mode)
    // resolved to, so this mock stays honest about what determineMode decided
    // instead of asserting a role the code never wrote.
    vi.mocked(prisma.conversationParticipant.findMany).mockImplementation(
      (async () => {
        const createdRole = vi.mocked(prisma.conversationParticipant.create).mock.calls[0]?.[0]
          ?.data.role as string | undefined;
        return [participantOf(CREW_A, createdRole)];
      }) as never,
    );

    const ctx = await resolveContext(
      groupSmsEvent(CREW_PHONE, VILLAGE_NUMBER, "grp-1", [
        { identifier: PROVIDER_PHONE, name: "Alice Provider" },
        { identifier: CREW_PHONE, name: "Charlie Crew" },
        { identifier: VILLAGE_NUMBER, name: "Village" },
      ]),
    );

    // The primary assertion: this MUST be team_group, not customer_group,
    // or the reply silently falls out of CREW_MODES in src/lib/inbox/queries.ts.
    expect(vi.mocked(prisma.conversation.create)).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ mode: "team_group" }) }),
    );
    expect(ctx).not.toBeNull();
    expect(ctx!.mode).toBe("team_group");
    expect(ctx!.role).toBe("crew");
  });

  it("group with the tenant's provider + a confirmed homeowner → customer_group", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_A_PRIMARY as never);
    setupNoSuppression();
    mockActorsByPhone({
      [PROVIDER_PHONE]: PROVIDER_A,
      "+14045559090": HOMEOWNER,
    });
    mockGroupConversationCreate();
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      participantOf(HOMEOWNER),
    ] as never);

    const ctx = await resolveContext(
      groupSmsEvent("+14045559090", VILLAGE_NUMBER, "grp-2", [
        { identifier: PROVIDER_PHONE, name: "Alice Provider" },
        { identifier: "+14045559090", name: "Bob Owner" },
      ]),
    );

    expect(ctx).not.toBeNull();
    expect(ctx!.mode).toBe("customer_group");
  });

  it("group with only the tenant's provider known (no confirmed crew yet) → customer_group, not team_group", async () => {
    // Guards against the fix over-firing: excluding the provider from
    // disqualifying "all known crew" must not by itself be enough to call a
    // group team_group: at least one confirmed crew participant is required.
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_A_PRIMARY as never);
    setupNoSuppression();
    mockActorsByPhone({ [PROVIDER_PHONE]: PROVIDER_A });
    mockGroupConversationCreate();
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      participantOf(PROVIDER_A, "homeowner"),
    ] as never);

    const ctx = await resolveContext(
      groupSmsEvent(PROVIDER_PHONE, VILLAGE_NUMBER, "grp-3", [
        { identifier: PROVIDER_PHONE, name: "Alice Provider" },
      ]),
    );

    expect(ctx).not.toBeNull();
    expect(ctx!.mode).toBe("customer_group");
  });

  it("group with provider + unregistered crew actor (no CrewMember row) → customer_group (setup wizard handles it)", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_A_PRIMARY as never);
    setupNoSuppression();
    mockActorsByPhone({
      [CREW_PHONE]: CREW_A,
      [PROVIDER_PHONE]: PROVIDER_A,
    });
    mockGroupConversationCreate();
    // Crew actor exists but has no active CrewMember row for this tenant.
    vi.mocked(prisma.crewMember.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      participantOf(CREW_A, "homeowner"),
    ] as never);

    const ctx = await resolveContext(
      groupSmsEvent(CREW_PHONE, VILLAGE_NUMBER, "grp-4", [
        { identifier: PROVIDER_PHONE, name: "Alice Provider" },
        { identifier: CREW_PHONE, name: "Charlie Crew" },
      ]),
    );

    expect(ctx).not.toBeNull();
    expect(ctx!.mode).toBe("customer_group");
  });
});

// ─── Group sender participant role (2026-09-11 incident) ─────────────────
//
// The tenant's own provider who texts first in a customer_group / team_group
// must be persisted as role provider. Mode-only role assignment labeled Avery
// as homeowner, so request_callback and the group agent treated him as the
// customer. A provider from a different tenant still falls back to homeowner.
describe("resolveContext: group sender participant role", () => {
  const PROVIDER_PHONE = "+14045550100";
  const CREW_PHONE = "+14045550202";
  const REMY_PHONE = "+14151000001";
  const VILLAGE_NUMBER = EP_A_PRIMARY.address;

  function mockActorsByPhone(byPhone: Record<string, unknown>) {
    vi.mocked(prisma.actor.findUnique).mockImplementation(
      (async ({ where }: { where: { phoneE164?: string } }) =>
        (where.phoneE164 ? byPhone[where.phoneE164] ?? null : null)) as never,
    );
  }

  function mockGroupConversationCreate() {
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.conversation.create).mockImplementation(
      (async ({ data }: { data: { tenantId: string; mode: string } }) => ({
        id: "new-group-conv",
        tenantId: data.tenantId,
        mode: data.mode,
        scopedToProviderProfileId: null,
      })) as never,
    );
    vi.mocked(prisma.conversationParticipant.create).mockResolvedValue({} as never);
    vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);
  }

  function findManyFromCreatedSender(
    sender: { id: string; kind: string; tenantId: string | null; firstName: string | null; lastName: string | null },
  ) {
    vi.mocked(prisma.conversationParticipant.findMany).mockImplementation(
      (async () => {
        const createdRole = vi.mocked(prisma.conversationParticipant.create).mock.calls[0]?.[0]
          ?.data.role as string | undefined;
        return [participantOf(sender, createdRole)];
      }) as never,
    );
  }

  it("provider who texts first in a new customer_group is persisted as role provider", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_A_PRIMARY as never);
    setupNoSuppression();
    mockActorsByPhone({ [PROVIDER_PHONE]: PROVIDER_A });
    mockGroupConversationCreate();
    findManyFromCreatedSender(PROVIDER_A);

    const ctx = await resolveContext(
      groupSmsEvent(PROVIDER_PHONE, VILLAGE_NUMBER, "grp-remy", [
        { identifier: PROVIDER_PHONE, name: "Alice Provider" },
        { identifier: REMY_PHONE, name: "Remy" },
        { identifier: VILLAGE_NUMBER, name: "Village" },
      ]),
    );

    expect(vi.mocked(prisma.conversation.create)).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ mode: "customer_group" }) }),
    );
    expect(vi.mocked(prisma.conversationParticipant.create)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ actorId: PROVIDER_A.id, role: "provider" }),
      }),
    );
    expect(ctx).not.toBeNull();
    expect(ctx!.mode).toBe("customer_group");
    expect(ctx!.role).toBe("provider");
  });

  it("unknown customer who texts in an existing customer_group is persisted as role homeowner", async () => {
    const remy = {
      id: "remy-1",
      kind: "homeowner",
      tenantId: null,
      firstName: "Remy",
      lastName: null,
    };
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_A_PRIMARY as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.actor.create).mockResolvedValue(remy as never);
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue({
      id: "existing-cg",
      tenantId: TENANT_A,
      mode: "customer_group",
      scopedToProviderProfileId: null,
    } as never);
    vi.mocked(prisma.conversationParticipant.create).mockResolvedValue({} as never);
    vi.mocked(prisma.conversationParticipant.findMany)
      .mockResolvedValueOnce([participantOf(PROVIDER_A, "provider")] as never)
      .mockResolvedValueOnce([
        participantOf(PROVIDER_A, "provider"),
        participantOf(remy, "homeowner"),
      ] as never);

    const ctx = await resolveContext(
      groupSmsEvent(REMY_PHONE, VILLAGE_NUMBER, "grp-existing", [
        { identifier: PROVIDER_PHONE, name: "Alice Provider" },
        { identifier: REMY_PHONE, name: "Remy" },
      ]),
    );

    expect(vi.mocked(prisma.conversationParticipant.create)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ actorId: remy.id, role: "homeowner" }),
      }),
    );
    expect(ctx).not.toBeNull();
    expect(ctx!.role).toBe("homeowner");
    expect(ctx!.actorId).toBe(remy.id);
  });

  it("provider from a different tenant texting a customer_group is still homeowner", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_A_PRIMARY as never);
    setupNoSuppression();
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(PROVIDER_B as never);
    vi.mocked(prisma.conversation.findUnique).mockResolvedValue({
      id: "existing-cg",
      tenantId: TENANT_A,
      mode: "customer_group",
      scopedToProviderProfileId: null,
    } as never);
    vi.mocked(prisma.conversationParticipant.create).mockResolvedValue({} as never);
    vi.mocked(prisma.conversationParticipant.findMany)
      .mockResolvedValueOnce([participantOf(HOMEOWNER)] as never)
      .mockResolvedValueOnce([
        participantOf(HOMEOWNER),
        participantOf(PROVIDER_B, "homeowner"),
      ] as never);

    const ctx = await resolveContext(
      groupSmsEvent("+14045550999", VILLAGE_NUMBER, "grp-cross-tenant", [
        { identifier: PROVIDER_PHONE, name: "Alice Provider" },
        { identifier: "+14045550999", name: "Eve Other" },
      ]),
    );

    expect(vi.mocked(prisma.conversationParticipant.create)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ actorId: PROVIDER_B.id, role: "homeowner" }),
      }),
    );
    expect(ctx).not.toBeNull();
    expect(ctx!.role).toBe("homeowner");
  });

  it("provider who texts first in a new team_group is persisted as role provider", async () => {
    vi.mocked(prisma.channelEndpoint.findFirst).mockResolvedValue(EP_A_PRIMARY as never);
    setupNoSuppression();
    mockActorsByPhone({
      [PROVIDER_PHONE]: PROVIDER_A,
      [CREW_PHONE]: CREW_A,
    });
    mockGroupConversationCreate();
    vi.mocked(prisma.crewMember.findFirst).mockResolvedValue({ id: "cm-1" } as never);
    findManyFromCreatedSender(PROVIDER_A);

    const ctx = await resolveContext(
      groupSmsEvent(PROVIDER_PHONE, VILLAGE_NUMBER, "grp-team", [
        { identifier: PROVIDER_PHONE, name: "Alice Provider" },
        { identifier: CREW_PHONE, name: "Charlie Crew" },
        { identifier: VILLAGE_NUMBER, name: "Village" },
      ]),
    );

    expect(vi.mocked(prisma.conversation.create)).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ mode: "team_group" }) }),
    );
    expect(vi.mocked(prisma.conversationParticipant.create)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ actorId: PROVIDER_A.id, role: "provider" }),
      }),
    );
    expect(ctx).not.toBeNull();
    expect(ctx!.mode).toBe("team_group");
    expect(ctx!.role).toBe("provider");
  });
});

describe("resolveAppSessionContext", () => {
  const APP_CONV = { id: "conv-app", tenantId: TENANT_A, mode: "provider_dm" };

  it("resolves a frozen provider Ctx on the app channel", async () => {
    vi.mocked(prisma.conversation.findFirst).mockResolvedValue(APP_CONV as never);
    vi.mocked(prisma.conversationParticipant.findMany).mockResolvedValue([
      {
        actorId: PROVIDER_A.id,
        role: "provider",
        actor: { firstName: "Alice", lastName: "Provider", tenantId: TENANT_A },
      },
    ] as never);

    const ctx = await resolveAppSessionContext(TENANT_A, "conv-app");

    expect(ctx).not.toBeNull();
    expect(ctx!.channel).toBe("app");
    expect(ctx!.mode).toBe("provider_dm");
    expect(ctx!.tenantId).toBe(TENANT_A);
    expect(ctx!.actorId).toBe(PROVIDER_A.id);
    expect(Object.isFrozen(ctx)).toBe(true);
    // The tenant filter must be part of the query itself, not a post-check.
    expect(vi.mocked(prisma.conversation.findFirst).mock.calls[0]![0]).toMatchObject({
      where: { tenantId: TENANT_A, mode: "provider_dm", primaryChannel: "app" },
    });
  });

  it("returns null when the conversation does not belong to the tenant", async () => {
    // Tenant-scoped WHERE clause → the row simply doesn't load.
    vi.mocked(prisma.conversation.findFirst).mockResolvedValue(null);

    const ctx = await resolveAppSessionContext(TENANT_B, "conv-app");
    expect(ctx).toBeNull();
  });
});
