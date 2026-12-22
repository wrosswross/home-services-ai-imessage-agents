// Tests for the group setup wizard.

import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindUniqueActor = vi.hoisted(() => vi.fn());
const mockFindUniqueConvCtx = vi.hoisted(() => vi.fn());
const mockCreateActor = vi.hoisted(() => vi.fn());
const mockUpdateConvCtx = vi.hoisted(() => vi.fn());
const mockCreateConvCtx = vi.hoisted(() => vi.fn());
const mockUpdateConversation = vi.hoisted(() => vi.fn());
const mockFindFirstCrewMember = vi.hoisted(() => vi.fn());
const mockCreateCrewMember = vi.hoisted(() => vi.fn());
const mockFindFirstParticipant = vi.hoisted(() => vi.fn());
const mockCreateParticipant = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: {
      findUnique: mockFindUniqueActor,
      create: mockCreateActor,
    },
    conversationContext: {
      findUnique: mockFindUniqueConvCtx,
      update: mockUpdateConvCtx,
      create: mockCreateConvCtx,
    },
    conversation: { update: mockUpdateConversation },
    crewMember: {
      findFirst: mockFindFirstCrewMember,
      create: mockCreateCrewMember,
    },
    conversationParticipant: {
      findFirst: mockFindFirstParticipant,
      create: mockCreateParticipant,
    },
  },
}));

import {
  isGroupSetupNeeded,
  getGroupSetupState,
  beginGroupSetup,
  handleGroupSetupAnswer,
} from "@/lib/group/setup";
import type { Ctx } from "@/lib/resolver";

const VILLAGE_PHONE = "+14041000005";
const PROVIDER_PHONE = "+14045550100";
const CREW_PHONE = "+14045550201";
const CONV_ID = "conv-group-setup-1";
const TENANT_ID = "tenant-1";

const CTX: Ctx = Object.freeze({
  conversationId: CONV_ID,
  mode: "customer_group" as const,
  channel: "sms" as const,
  tenantId: TENANT_ID,
  actorId: "actor-provider-1",
  role: "provider" as const,
  participants: Object.freeze([]),
  scopedToProviderProfileId: null,
});

const PARTICIPANTS = [
  { identifier: VILLAGE_PHONE, name: "Village" },
  { identifier: PROVIDER_PHONE, name: "Drew" },
  { identifier: CREW_PHONE, name: "Carlos" },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockFindUniqueConvCtx.mockResolvedValue(null);
  mockCreateConvCtx.mockResolvedValue({});
  mockUpdateConvCtx.mockResolvedValue({});
  mockUpdateConversation.mockResolvedValue({});
  mockCreateActor.mockResolvedValue({ id: "new-actor-id", kind: "crew" });
  mockFindFirstCrewMember.mockResolvedValue(null);
  mockCreateCrewMember.mockResolvedValue({});
  mockFindFirstParticipant.mockResolvedValue(null);
  mockCreateParticipant.mockResolvedValue({});
});

describe("isGroupSetupNeeded", () => {
  it("returns true when a participant has no actor record", async () => {
    // Carlos has no actor yet.
    mockFindUniqueActor.mockResolvedValue(null);

    const result = await isGroupSetupNeeded(PARTICIPANTS, VILLAGE_PHONE);
    expect(result).toBe(true);
  });

  it("returns false when all participants have actor records", async () => {
    mockFindUniqueActor.mockResolvedValue({ id: "actor-1" });

    const result = await isGroupSetupNeeded(PARTICIPANTS, VILLAGE_PHONE);
    expect(result).toBe(false);
  });

  it("excludes Village's own number from the check", async () => {
    // Only one real other participant (PROVIDER_PHONE); they have an actor.
    mockFindUniqueActor.mockResolvedValue({ id: "actor-provider" });

    const result = await isGroupSetupNeeded(
      [{ identifier: VILLAGE_PHONE, name: "Village" }, { identifier: PROVIDER_PHONE, name: "Drew" }],
      VILLAGE_PHONE,
    );
    expect(result).toBe(false);
  });

  it("returns false for empty participants list", async () => {
    const result = await isGroupSetupNeeded([], VILLAGE_PHONE);
    expect(result).toBe(false);
  });
});

describe("getGroupSetupState", () => {
  it("returns null when no ConversationContext exists", async () => {
    mockFindUniqueConvCtx.mockResolvedValue(null);
    expect(await getGroupSetupState(CONV_ID)).toBeNull();
  });

  it("returns null when state key is missing from collectedFacts", async () => {
    mockFindUniqueConvCtx.mockResolvedValue({ collectedFacts: {} });
    expect(await getGroupSetupState(CONV_ID)).toBeNull();
  });

  it("returns 'awaiting_answer' when state is set", async () => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: { __group_setup_state: "awaiting_answer" },
    });
    expect(await getGroupSetupState(CONV_ID)).toBe("awaiting_answer");
  });

  it("returns 'done' when setup is complete", async () => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: { __group_setup_state: "done" },
    });
    expect(await getGroupSetupState(CONV_ID)).toBe("done");
  });

  it("returns done when Village created the group", async () => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: { __village_created_group: true },
    });
    expect(await getGroupSetupState(CONV_ID)).toBe("done");
  });
});

describe("beginGroupSetup", () => {
  it("stores participants and transitions state to awaiting_answer", async () => {
    await beginGroupSetup(CONV_ID, PARTICIPANTS, VILLAGE_PHONE);

    expect(mockCreateConvCtx).toHaveBeenCalledOnce();
    const created = mockCreateConvCtx.mock.calls[0]![0].data.collectedFacts as Record<string, unknown>;
    expect(created.__group_setup_state).toBe("awaiting_answer");
    const stored = created.__group_setup_participants as Array<{ phone: string }>;
    // Should NOT include Village's phone
    expect(stored.every((p) => p.phone !== VILLAGE_PHONE)).toBe(true);
    // Should include provider and crew phones
    expect(stored.some((p) => p.phone === PROVIDER_PHONE)).toBe(true);
    expect(stored.some((p) => p.phone === CREW_PHONE)).toBe(true);
  });
});

describe("handleGroupSetupAnswer", () => {
  const storedParticipants = [{ phone: CREW_PHONE, name: "Carlos" }];

  beforeEach(() => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: {
        __group_setup_state: "awaiting_answer",
        __group_setup_participants: storedParticipants,
      },
    });
    mockFindUniqueActor.mockResolvedValue(null); // unknown actor → will be created
  });

  it("ambiguous answer → asks again without DB changes", async () => {
    const result = await handleGroupSetupAnswer(CTX, "yeah sounds good", [], VILLAGE_PHONE);
    expect(result.text).toMatch(/crew.*customer|customer.*crew/i);
    expect(mockUpdateConversation).not.toHaveBeenCalled();
    expect(mockCreateActor).not.toHaveBeenCalled();
  });

  it("'crew' answer → updates conversation mode to team_group, registers participant as crew", async () => {
    const result = await handleGroupSetupAnswer(CTX, "crew", [], VILLAGE_PHONE);

    expect(result.text).toMatch(/crew/i);
    expect(mockUpdateConversation).toHaveBeenCalledWith({
      where: { id: CONV_ID },
      data: { mode: "team_group" },
    });
    expect(mockCreateActor).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ kind: "crew", phoneE164: CREW_PHONE }),
    }));
    expect(mockCreateCrewMember).toHaveBeenCalledOnce();
  });

  it("'customer' answer → keeps customer_group mode, registers participant as homeowner", async () => {
    const result = await handleGroupSetupAnswer(CTX, "customer", [], VILLAGE_PHONE);

    expect(result.text).toMatch(/customer/i);
    expect(mockUpdateConversation).not.toHaveBeenCalled(); // mode stays customer_group
    expect(mockCreateActor).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ kind: "homeowner", phoneE164: CREW_PHONE }),
    }));
    expect(mockCreateCrewMember).not.toHaveBeenCalled();
  });

  it("'team members' answer matches crew pattern", async () => {
    const result = await handleGroupSetupAnswer(CTX, "these are my team members", [], VILLAGE_PHONE);
    expect(mockUpdateConversation).toHaveBeenCalledWith(expect.objectContaining({
      data: { mode: "team_group" },
    }));
    expect(result.text).toMatch(/crew/i);
  });

  it("'client' answer matches customer pattern", async () => {
    const result = await handleGroupSetupAnswer(CTX, "this is my client", [], VILLAGE_PHONE);
    expect(mockUpdateConversation).not.toHaveBeenCalled();
    expect(result.text).toMatch(/customer/i);
  });

  it("'customer' answer does not register a stored provider phone as homeowner", async () => {
    const REMY_PHONE = "+14151000001";
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: {
        __group_setup_state: "awaiting_answer",
        __group_setup_participants: [
          { phone: PROVIDER_PHONE, name: "Avery" },
          { phone: REMY_PHONE, name: "Remy" },
        ],
      },
    });
    mockFindUniqueActor.mockImplementation(
      async ({ where }: { where: { phoneE164?: string } }) => {
        if (where.phoneE164 === PROVIDER_PHONE) {
          return { id: "actor-provider-1", kind: "provider" };
        }
        return null;
      },
    );
    mockCreateActor.mockResolvedValue({ id: "actor-remy", kind: "homeowner" });

    const result = await handleGroupSetupAnswer(CTX, "customer", [], VILLAGE_PHONE);

    expect(result.text).toMatch(/customer/i);
    expect(mockCreateActor).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ kind: "homeowner", phoneE164: REMY_PHONE }),
      }),
    );
    expect(mockCreateActor).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ phoneE164: PROVIDER_PHONE }),
      }),
    );

    const created = mockCreateParticipant.mock.calls.map(
      (call) => (call[0] as { data: { actorId: string; role: string } }).data,
    );
    expect(created).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ actorId: "actor-provider-1", role: "provider" }),
        expect.objectContaining({ actorId: "actor-remy", role: "homeowner" }),
      ]),
    );
    expect(created.some((row) => row.actorId === "actor-provider-1" && row.role === "homeowner")).toBe(
      false,
    );
  });
});
