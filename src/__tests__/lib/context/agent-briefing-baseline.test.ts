/**
 * Inventory baseline: measure live-assembly query/section/char size
 * for a substantial mocked history.
 */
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
const mockMultiProviderContext = vi.hoisted(() => vi.fn());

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
  mockDossierFindUnique.mockResolvedValue(null);
  mockMultiProviderContext.mockResolvedValue(null);
  mockFindManyMemory.mockResolvedValue([]);
  mockQueryRaw.mockResolvedValue([]);
  mockMemoryAggregate.mockResolvedValue({
    _count: { _all: 12 },
    _max: { createdAt: new Date("2026-08-01T12:00:00.000Z") },
  });
  mockTaskCount.mockResolvedValue(5);
  mockCommitmentCount.mockResolvedValue(8);
  mockEventAggregate.mockResolvedValue({
    _count: { _all: 10 },
    _max: { createdAt: new Date("2026-08-01T12:00:00.000Z") },
  });
  mockDirectiveCount.mockResolvedValue(4);
  mockFindFirstActor.mockResolvedValue({
    kind: "homeowner",
    firstName: "Karen",
    lastName: "Smith",
    phoneE164: "+14045550100",
    email: "karen@example.com",
  });

  mockMemoryContext.mockResolvedValue(
    [
      "## Context: Karen",
      "Identity: Karen Smith, +14045550100",
      "Preferences: Thursday mornings. Text before arrival.",
      "Pricing: $45/visit with 10% loyalty discount.",
      "Logistics: Gate code 4421. Dog Baxter must be inside.",
      "Relationship: Customer since 2024. Referred two neighbors.",
    ].join("\n"),
  );
  mockDirectivesContext.mockResolvedValue(
    [
      "## Standing instructions",
      "These are rules set by the provider. Follow them unless the provider explicitly overrides one in this conversation.",
      "- Minimum job is $150",
      "- Always ask for photos of the work area",
      "- No commercial properties",
      "- Confirm gate codes before arrival",
    ].join("\n"),
  );
  mockFindManyTasks.mockResolvedValue(
    Array.from({ length: 5 }, (_, i) => ({
      kind: "quote_requested",
      title: `Open task ${i + 1} for Karen`,
      createdAt: new Date(`2026-07-${10 + i}T12:00:00.000Z`),
    })),
  );
  mockFindManyCommitments.mockResolvedValue(
    Array.from({ length: 8 }, (_, i) => ({
      madeBy: i % 2 === 0 ? "village" : "provider",
      content: `Promise ${i + 1}: follow up on item ${i + 1}`,
      dueAt: null,
    })),
  );
  mockFindManyEvents.mockResolvedValue([
    {
      kind: "quote_sent",
      summary: "Sent quote Q-100 for fence repair",
      createdAt: new Date("2026-07-20T15:00:00.000Z"),
      metadata: { publicUrl: "https://example.com/q/100" },
    },
    ...Array.from({ length: 9 }, (_, i) => ({
      kind: "dashboard_action",
      summary: `Activity ${i + 1}: provider asked Village something`,
      createdAt: new Date(`2026-07-${10 + i}T10:00:00.000Z`),
      metadata: {},
    })),
  ]);
  mockOpsBundle.mockResolvedValue(
    [
      "## Open jobs for Karen",
      "- accepted · Lawn care · 2026-07-12 14:00 · $150.00 · 123 Oak St",
      "- confirmed · Hedge trim · 2026-07-19 09:00 · $80.00",
      "",
      "## Open quotes / invoices for Karen",
      "- quote Q-100 · sent · $420.00",
      "- invoice INV-9 · viewed · $150.00",
      "",
      "## CRM notes for Karen",
      "- Prefers side-yard access. Leave invoice in mailbox.",
      "Custom fields:",
      "- gate_code: 4421",
      "",
      "## Recent customer messages (this thread)",
      '- "Can you come Thursday?"',
      '- "The dog will be inside."',
    ].join("\n"),
  );
});

describe("buildAgentBriefing baseline", () => {
  it("records query count, section count, and char size for substantial history", async () => {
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

    expect(briefing).toBeTruthy();
    const debug = __getBriefingDebug();
    expect(debug).toBeTruthy();
    expect(debug!.source).toBe("live");
    expect(debug!.sectionCount).toBeGreaterThanOrEqual(6);
    expect(debug!.assembledChars).toBeGreaterThan(2000);
    // Live path: actor + parallel arms + version aggregates + entity lookup
    expect(debug!.queryCount).toBeGreaterThanOrEqual(8);
    expect(debug!.queryCount).toBeLessThanOrEqual(20);

    // Rough token estimate for the handoff table
    const tokenEstimate = Math.ceil(debug!.assembledChars / 4);
    expect(tokenEstimate).toBeGreaterThan(500);

    // Keep fixture under budget so baseline reflects full content size intent
    expect(debug!.assembledChars).toBeLessThanOrEqual(6000);

     
    console.log(
      JSON.stringify({
        briefingBaseline: {
          source: debug!.source,
          queryCount: debug!.queryCount,
          sectionCount: debug!.sectionCount,
          assembledChars: debug!.assembledChars,
          tokenEstimate,
          dossierHitQueries: 2,
        },
      }),
    );
  });
});
