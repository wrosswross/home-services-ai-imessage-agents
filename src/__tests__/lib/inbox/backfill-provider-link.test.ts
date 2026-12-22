import { describe, it, expect, vi, beforeEach } from "vitest";

import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";

const { loadLinkedProviderProfileId } = vi.hoisted(() => ({
  loadLinkedProviderProfileId: vi.fn(),
}));

const mockLoadCollectedFacts = vi.hoisted(() => vi.fn());
const mockMergeCollectedFacts = vi.hoisted(() => vi.fn());

vi.mock("@/lib/tools/homeowner/provider-link", () => ({
  loadLinkedProviderProfileId,
}));

vi.mock("@/lib/calendar/calendar-facts", () => ({
  loadCollectedFacts: mockLoadCollectedFacts,
  mergeCollectedFacts: mockMergeCollectedFacts,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findUnique: vi.fn() },
    conversation: { update: vi.fn() },
    conversationEvent: { create: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn() },
}));

import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import {
  backfillProviderLink,
  resolvePendingProviderLink,
} from "@/lib/inbox/backfill-provider-link";

const PROVIDER_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const PROVIDER_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const CONV_ID = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const ACTOR_ID = "dddddddd-dddd-dddd-dddd-dddddddddddd";

beforeEach(() => {
  vi.clearAllMocks();
  loadLinkedProviderProfileId.mockResolvedValue(null);
  mockLoadCollectedFacts.mockResolvedValue({});
  mockMergeCollectedFacts.mockResolvedValue(undefined);
  vi.mocked(prisma.actor.findUnique).mockResolvedValue({
    phoneE164: "+14045550100",
    firstName: "Maya",
  } as never);
  vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);
  vi.mocked(prisma.conversationEvent.create).mockResolvedValue({} as never);
  vi.mocked(prisma.$queryRaw).mockResolvedValue([]);
});

describe("backfillProviderLink", () => {
  it("exactly one candidate → updates conversation, writes event, returns linked", async () => {
    vi.mocked(prisma.$queryRaw)
      .mockResolvedValueOnce([{ provider_profile_id: PROVIDER_A }])
      .mockResolvedValueOnce([{ id: PROVIDER_A, business_name: "Farah Detailing" }]);

    const result = await backfillProviderLink({
      conversationId: CONV_ID,
      actorId: ACTOR_ID,
      tenantId: VILLAGE_HOUSE_TENANT_ID,
      mode: "homeowner_dm",
    });

    expect(result).toEqual({
      status: "linked",
      linkedProviderProfileId: PROVIDER_A,
      businessName: "Farah Detailing",
    });
    expect(prisma.conversation.update).toHaveBeenCalledWith({
      where: { id: CONV_ID },
      data: { linkedProviderProfileId: PROVIDER_A },
    });
  });

  it("two distinct candidates → asks clarifying question, stores pending", async () => {
    vi.mocked(prisma.$queryRaw)
      .mockResolvedValueOnce([
        { provider_profile_id: PROVIDER_A },
        { provider_profile_id: PROVIDER_B },
      ])
      .mockResolvedValueOnce([
        { id: PROVIDER_A, business_name: "Farah Detailing" },
        { id: PROVIDER_B, business_name: "Green Lawns" },
      ]);

    const result = await backfillProviderLink({
      conversationId: CONV_ID,
      actorId: ACTOR_ID,
      tenantId: VILLAGE_HOUSE_TENANT_ID,
      mode: "homeowner_dm",
    });

    expect(result.status).toBe("needs_disambiguation");
    if (result.status !== "needs_disambiguation") return;
    expect(result.question).toContain("1) Farah Detailing");
    expect(result.question).toContain("2) Green Lawns");
    expect(prisma.conversation.update).not.toHaveBeenCalled();
    expect(mockMergeCollectedFacts).toHaveBeenCalledWith(
      CONV_ID,
      expect.objectContaining({
        pending_provider_link_candidates: expect.objectContaining({
          candidates: expect.arrayContaining([
            expect.objectContaining({ providerProfileId: PROVIDER_A }),
          ]),
        }),
      }),
    );
  });

  it("a Village ad lead's board copy never claims the thread; another business still does", async () => {
    const metaLead = {
      __first_session_meta_lead: { platform: "fb", adminAccountId: "acct-1", answers: [], mirrorProviderProfileId: PROVIDER_A },
    };
    mockLoadCollectedFacts.mockResolvedValue(metaLead);
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ provider_profile_id: PROVIDER_A }]);
    const args = { conversationId: CONV_ID, actorId: ACTOR_ID, tenantId: VILLAGE_HOUSE_TENANT_ID, mode: "homeowner_dm" as const };

    expect(await backfillProviderLink(args)).toEqual({ status: "noop" });
    expect(prisma.conversation.update).not.toHaveBeenCalled();

    vi.mocked(prisma.$queryRaw)
      .mockResolvedValueOnce([{ provider_profile_id: PROVIDER_A }, { provider_profile_id: PROVIDER_B }])
      .mockResolvedValueOnce([{ id: PROVIDER_B, business_name: "Pure Pressure" }]);
    expect(await backfillProviderLink(args)).toEqual({
      status: "linked",
      linkedProviderProfileId: PROVIDER_B,
      businessName: "Pure Pressure",
    });
  });

  it("conversation already linked → noop", async () => {
    loadLinkedProviderProfileId.mockResolvedValueOnce(PROVIDER_A);

    const result = await backfillProviderLink({
      conversationId: CONV_ID,
      actorId: ACTOR_ID,
      tenantId: VILLAGE_HOUSE_TENANT_ID,
      mode: "homeowner_dm",
    });

    expect(result).toEqual({ status: "noop" });
    expect(prisma.actor.findUnique).not.toHaveBeenCalled();
  });

  it("tenant is NOT the house tenant → noop", async () => {
    const result = await backfillProviderLink({
      conversationId: CONV_ID,
      actorId: ACTOR_ID,
      tenantId: PROVIDER_A,
      mode: "homeowner_dm",
    });

    expect(result).toEqual({ status: "noop" });
    expect(loadLinkedProviderProfileId).not.toHaveBeenCalled();
  });

  it("actor has no phone → noop", async () => {
    vi.mocked(prisma.actor.findUnique).mockResolvedValueOnce({
      phoneE164: null,
      firstName: "Maya",
    } as never);

    const result = await backfillProviderLink({
      conversationId: CONV_ID,
      actorId: ACTOR_ID,
      tenantId: VILLAGE_HOUSE_TENANT_ID,
      mode: "homeowner_dm",
    });

    expect(result).toEqual({ status: "noop" });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("thrown DB error → noop (fail-soft)", async () => {
    vi.mocked(prisma.actor.findUnique).mockRejectedValueOnce(
      new Error("connection refused"),
    );

    await expect(
      backfillProviderLink({
        conversationId: CONV_ID,
        actorId: ACTOR_ID,
        tenantId: VILLAGE_HOUSE_TENANT_ID,
        mode: "homeowner_dm",
      }),
    ).resolves.toEqual({ status: "noop" });

    expect(logger.warn).toHaveBeenCalledWith(
      "inbound.backfill_provider_link_failed",
      expect.objectContaining({
        conversationId: CONV_ID,
        actorId: ACTOR_ID,
        error: "connection refused",
      }),
    );
  });
});

describe("resolvePendingProviderLink", () => {
  it("resolves numbered reply to a DB link deterministically", async () => {
    mockLoadCollectedFacts.mockResolvedValue({
      pending_provider_link_candidates: {
        askedAt: "2026-08-11T12:00:00.000Z",
        candidates: [
          { providerProfileId: PROVIDER_A, businessName: "Farah Detailing" },
          { providerProfileId: PROVIDER_B, businessName: "Green Lawns" },
        ],
      },
    });

    const result = await resolvePendingProviderLink({
      conversationId: CONV_ID,
      actorId: ACTOR_ID,
      body: "2",
    });

    expect(result).toEqual({
      status: "linked",
      linkedProviderProfileId: PROVIDER_B,
      businessName: "Green Lawns",
    });
    expect(prisma.conversation.update).toHaveBeenCalledWith({
      where: { id: CONV_ID },
      data: { linkedProviderProfileId: PROVIDER_B },
    });
    expect(prisma.conversationEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        metadata: { source: "disambiguation_reply" },
      }),
    });
  });
});
