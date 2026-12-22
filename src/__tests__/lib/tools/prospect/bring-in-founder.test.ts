import { beforeEach, describe, expect, it, vi } from "vitest";

const mockOpen = vi.hoisted(() => vi.fn());
const mockAlert = vi.hoisted(() => vi.fn());
const mockTrack = vi.hoisted(() => vi.fn());
const mockPrisma = vi.hoisted(() => ({
  providerSignupDraft: { findUnique: vi.fn() },
  actor: { findUnique: vi.fn() },
}));

vi.mock("@/lib/first-session/founder-group", () => ({
  openFounderGroup: (...args: unknown[]) => mockOpen(...args),
}));
vi.mock("@/lib/internal-review/send", () => ({
  sendFounderHandoffAlert: (...args: unknown[]) => mockAlert(...args),
}));
vi.mock("@/lib/prospect/track", () => ({
  trackProspectEvent: (...args: unknown[]) => mockTrack(...args),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/context", () => ({
  requireCtx: () => ({ conversationId: "conv-1", actorId: "actor-1" }),
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { buildAgentFounderIntro } from "@/lib/first-session/founder-handoff";
import { buildProspectTools } from "@/lib/tools/prospect/prospect-tools";
import { isWriteToolName } from "@/agents/shared/write-tools";

type Handler = (input: unknown, opts: unknown) => Promise<string>;

function bringInFounder(): Handler {
  const found = buildProspectTools("draft-1").find((t) => t.name === "bring_in_founder");
  if (!found) throw new Error("missing bring_in_founder");
  return (found as unknown as { handler: Handler }).handler;
}

const REASON = "wants to talk through pricing for commercial truck washes";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.providerSignupDraft.findUnique.mockResolvedValue({
    firstName: "Noe",
    businessName: "Shine Up",
  });
  mockPrisma.actor.findUnique.mockResolvedValue({ phoneE164: "+17541000001" });
  mockAlert.mockResolvedValue(undefined);
  mockTrack.mockResolvedValue(undefined);
});

describe("buildAgentFounderIntro", () => {
  it("tells Avery who and why in one text", () => {
    expect(
      buildAgentFounderIntro({ firstName: "Noe", businessName: "Shine Up", reason: `${REASON}.` }),
    ).toBe(
      "Hi! Meet Avery Hollis, Village's founder. Avery, Noe from Shine Up wants to talk through pricing for commercial truck washes. I'll let you two take it from here.",
    );
  });

  it("works with less to go on and never sends a dash", () => {
    const intro = buildAgentFounderIntro({ reason: "asked for a call — soon" });
    expect(intro).toContain("Avery, they asked for a call , soon.");
    expect(intro).not.toMatch(/[–—]/);
    expect(buildAgentFounderIntro({ businessName: "Shine Up", reason: "x" })).toContain(
      "the owner of Shine Up",
    );
  });
});

describe("bring_in_founder", () => {
  it("opens the founder group with the intro and emails Avery the reason", async () => {
    mockOpen.mockResolvedValue({ ok: true, groupId: "g1", groupConversationId: "c2", replayed: false });
    const result = await bringInFounder()({ reason: REASON }, {});

    expect(mockOpen).toHaveBeenCalledWith(
      expect.objectContaining({
        dmConversationId: "conv-1",
        leadActorId: "actor-1",
        leadPhoneE164: "+17541000001",
        path: "agent",
        intro: expect.stringContaining("Noe from Shine Up wants to talk through pricing"),
      }),
    );
    expect(mockAlert).toHaveBeenCalledWith(
      expect.objectContaining({ path: "agent", answer: REASON, groupOpened: true }),
    );
    expect(result).toMatch(/Group text started/);
  });

  it("points back to the open group instead of starting another", async () => {
    mockOpen.mockResolvedValue({ ok: true, groupId: "g1", groupConversationId: "c2", replayed: true });
    const result = await bringInFounder()({ reason: REASON }, {});
    expect(result).toMatch(/already in a group text/);
    expect(mockAlert).not.toHaveBeenCalled();
  });

  it("still gets Avery the number when the group can't start", async () => {
    mockOpen.mockResolvedValue({ ok: false, reason: "no_group_id" });
    const result = await bringInFounder()({ reason: REASON }, {});
    expect(mockAlert).toHaveBeenCalledWith(expect.objectContaining({ groupOpened: false }));
    expect(result).toMatch(/text them directly/);
    expect(result).toMatch(/Don't say a group text started/);
  });

  it("is a write tool, so a send retry never opens the group twice", () => {
    expect(isWriteToolName("bring_in_founder")).toBe(true);
  });
});
