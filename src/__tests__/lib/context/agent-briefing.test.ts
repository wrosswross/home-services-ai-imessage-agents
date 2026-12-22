import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindFirstActor = vi.hoisted(() => vi.fn());
const mockFindManyTasks = vi.hoisted(() => vi.fn());
const mockFindManyCommitments = vi.hoisted(() => vi.fn());
const mockFindManyEvents = vi.hoisted(() => vi.fn());
const mockFindManyMemory = vi.hoisted(() => vi.fn());
const mockMemoryAggregate = vi.hoisted(() => vi.fn());
const mockTaskCount = vi.hoisted(() => vi.fn());
const mockCommitmentCount = vi.hoisted(() => vi.fn());
const mockEventAggregate = vi.hoisted(() => vi.fn());
const mockDirectiveCount = vi.hoisted(() => vi.fn());
const mockDossierFindUnique = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockMemoryContext = vi.hoisted(() => vi.fn());
const mockDirectivesContext = vi.hoisted(() => vi.fn());
const mockOpsBundle = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findFirst: mockFindFirstActor },
    inboxTask: { findMany: mockFindManyTasks, count: mockTaskCount },
    commitment: { findMany: mockFindManyCommitments, count: mockCommitmentCount },
    conversationEvent: {
      findMany: mockFindManyEvents,
      aggregate: mockEventAggregate,
    },
    customerMemoryEntry: {
      findMany: mockFindManyMemory,
      aggregate: mockMemoryAggregate,
    },
    businessDirective: { count: mockDirectiveCount },
    customerDossier: { findUnique: mockDossierFindUnique },
    $queryRaw: mockQueryRaw,
  },
}));

const mockMultiProviderContext = vi.hoisted(() => vi.fn());

vi.mock("@/lib/memory/prompt-context", () => ({
  buildCustomerMemoryContext: mockMemoryContext,
  buildDirectivesContext: mockDirectivesContext,
  buildMultiProviderContext: mockMultiProviderContext,
}));

vi.mock("@/lib/context/customer-ops-bundle", () => ({
  buildCustomerOpsBundleSection: mockOpsBundle,
}));

import {
  __getBriefingDebug,
  __resetBriefingDebug,
  buildAgentBriefing,
} from "@/lib/context/agent-briefing";

const TENANT = "11111111-1111-4111-8111-111111111111";
const CUSTOMER = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  vi.clearAllMocks();
  __resetBriefingDebug();
  mockMemoryContext.mockResolvedValue(null);
  mockDirectivesContext.mockResolvedValue(null);
  mockMultiProviderContext.mockResolvedValue(null);
  mockFindManyTasks.mockResolvedValue([]);
  mockFindManyCommitments.mockResolvedValue([]);
  mockFindManyEvents.mockResolvedValue([]);
  mockFindManyMemory.mockResolvedValue([]);
  mockOpsBundle.mockResolvedValue(null);
  mockDossierFindUnique.mockResolvedValue(null);
  mockMemoryAggregate.mockResolvedValue({
    _count: { _all: 0 },
    _max: { createdAt: null },
  });
  mockTaskCount.mockResolvedValue(0);
  mockCommitmentCount.mockResolvedValue(0);
  mockEventAggregate.mockResolvedValue({
    _count: { _all: 0 },
    _max: { createdAt: null },
  });
  mockDirectiveCount.mockResolvedValue(0);
  mockQueryRaw.mockResolvedValue([]);
  mockFindFirstActor.mockResolvedValue({
    kind: "homeowner",
    firstName: "Karen",
    lastName: "Smith",
    phoneE164: "+14045550100",
    email: "karen@example.com",
  });
});

describe("buildAgentBriefing", () => {
  it("returns null without a tenant or customer", async () => {
    expect(
      await buildAgentBriefing({
        tenantId: null,
        customerActorId: CUSTOMER,
        perspective: "provider",
      }),
    ).toBeNull();
    expect(
      await buildAgentBriefing({
        tenantId: TENANT,
        customerActorId: null,
        perspective: "provider",
      }),
    ).toBeNull();
  });

  it("returns null when every section is empty", async () => {
    const briefing = await buildAgentBriefing({
      tenantId: TENANT,
      customerActorId: CUSTOMER,
      customerName: "Karen",
      perspective: "provider",
      forceLive: true,
    });
    expect(briefing).toBeNull();
  });

  it("assembles memory, tasks, commitments, ops bundle, and recent activity", async () => {
    mockMemoryContext.mockResolvedValue("## What we know about Karen\n- Likes mornings");
    mockDirectivesContext.mockResolvedValue("## Standing instructions\n- Minimum job $150");
    mockFindManyTasks.mockResolvedValue([
      { kind: "quote_requested", title: "Send Karen a quote", createdAt: new Date() },
    ]);
    mockFindManyCommitments.mockResolvedValue([
      { madeBy: "village", content: "Send a calendar invite once confirmed", dueAt: null },
    ]);
    mockFindManyEvents.mockResolvedValue([
      { kind: "dashboard_action", summary: "Provider asked Village: draft quote", createdAt: new Date() },
    ]);
    mockOpsBundle.mockResolvedValue(
      "## Open jobs for Karen\n- accepted · Lawn care · 2026-07-12 14:00 · $150.00",
    );

    const briefing = await buildAgentBriefing({
      tenantId: TENANT,
      customerActorId: CUSTOMER,
      customerName: "Karen",
      phoneE164: "+14045550100",
      email: "karen@example.com",
      conversationId: "33333333-3333-4333-8333-333333333333",
      perspective: "provider",
      forceLive: true,
    });

    expect(briefing).toContain("What we know about Karen");
    expect(briefing).toContain("Standing instructions");
    expect(briefing).toContain("Open provider tasks for Karen");
    expect(briefing).toContain("Open promises involving Karen");
    expect(briefing).toContain("Send a calendar invite once confirmed");
    expect(briefing).toContain("Open jobs for Karen");
    expect(briefing).toContain("Recent activity for Karen");

    // Highest salience (commitments) should appear after lower-salience sections
    expect(briefing!.indexOf("Recent activity")).toBeLessThan(
      briefing!.indexOf("Open promises"),
    );

    expect(mockOpsBundle).toHaveBeenCalledWith({
      tenantId: TENANT,
      customerName: "Karen",
      phoneE164: "+14045550100",
      email: "karen@example.com",
      conversationId: "33333333-3333-4333-8333-333333333333",
    });
    expect(mockDirectivesContext).toHaveBeenCalledWith(TENANT, {
      customerActorId: CUSTOMER,
      customerName: "Karen",
    });
  });

  it("uses a fresh dossier and skips live assembly", async () => {
    const dossierText = "## Cached dossier for Karen\n- Prefers mornings";
    mockDossierFindUnique.mockResolvedValue({
      briefingText: dossierText,
      versionHash: "abc",
      refreshedAt: new Date(),
    });
    mockMemoryAggregate.mockResolvedValue({
      _count: { _all: 2 },
      _max: { createdAt: new Date(Date.now() - 60_000) },
    });

    const briefing = await buildAgentBriefing({
      tenantId: TENANT,
      customerActorId: CUSTOMER,
      customerName: "Karen",
      perspective: "provider",
    });

    expect(briefing).toBe(dossierText);
    expect(mockMemoryContext).not.toHaveBeenCalled();
    expect(__getBriefingDebug()?.source).toBe("dossier");
    expect(__getBriefingDebug()?.queryCount).toBeLessThanOrEqual(2);
  });

  it("falls back to live assembly when dossier is stale", async () => {
    mockDossierFindUnique.mockResolvedValue({
      briefingText: "## Stale",
      versionHash: "old",
      refreshedAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
    });
    mockMemoryContext.mockResolvedValue("## Context: Karen\n- Fresh fact");

    const briefing = await buildAgentBriefing({
      tenantId: TENANT,
      customerActorId: CUSTOMER,
      customerName: "Karen",
      perspective: "provider",
    });

    expect(briefing).toContain("Fresh fact");
    expect(briefing).not.toContain("## Stale");
    expect(__getBriefingDebug()?.source).toBe("live");
  });

  it("falls back when memory is newer than dossier refresh", async () => {
    const refreshedAt = new Date(Date.now() - 60_000);
    mockDossierFindUnique.mockResolvedValue({
      briefingText: "## Old dossier",
      versionHash: "v1",
      refreshedAt,
    });
    mockMemoryAggregate.mockResolvedValue({
      _count: { _all: 3 },
      _max: { createdAt: new Date() },
    });
    mockMemoryContext.mockResolvedValue("## Context: Karen\n- Newer memory");

    const briefing = await buildAgentBriefing({
      tenantId: TENANT,
      customerActorId: CUSTOMER,
      customerName: "Karen",
      perspective: "provider",
    });

    expect(briefing).toContain("Newer memory");
    expect(__getBriefingDebug()?.source).toBe("live");
  });

  it("loads multi-provider context for homeowner perspective when provider name is set", async () => {
    mockMultiProviderContext.mockResolvedValue("## Multi-provider awareness\n- A\n- B");
    mockMemoryContext.mockResolvedValue("## Context: Karen\n- Prefers mornings");

    const briefing = await buildAgentBriefing({
      tenantId: TENANT,
      customerActorId: CUSTOMER,
      customerName: "Karen",
      perspective: "homeowner",
      activeProviderName: "Patel Plumbing",
      forceLive: true,
    });

    expect(mockMultiProviderContext).toHaveBeenCalledWith(CUSTOMER, "Patel Plumbing");
    expect(briefing).toContain("Multi-provider awareness");
  });

  it("falls back to actor phone/email when not passed in", async () => {
    mockOpsBundle.mockResolvedValue("## CRM notes for Karen\n- Gate code 42");

    await buildAgentBriefing({
      tenantId: TENANT,
      customerActorId: CUSTOMER,
      customerName: "Karen",
      perspective: "provider",
      forceLive: true,
    });

    expect(mockOpsBundle).toHaveBeenCalledWith(
      expect.objectContaining({
        phoneE164: "+14045550100",
        email: "karen@example.com",
      }),
    );
  });

  it("fails soft when a query throws", async () => {
    mockFindManyEvents.mockRejectedValue(new Error("db down"));

    const briefing = await buildAgentBriefing({
      tenantId: TENANT,
      customerActorId: CUSTOMER,
      customerName: "Karen",
      perspective: "provider",
      forceLive: true,
    });

    expect(briefing).toBeNull();
  });
});
