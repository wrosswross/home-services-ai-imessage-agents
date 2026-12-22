import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindManyMemory = vi.hoisted(() => vi.fn());
const mockFindManyDirectives = vi.hoisted(() => vi.fn());
const mockFindFirstEvent = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    customerMemoryEntry: { findMany: mockFindManyMemory },
    businessDirective: { findMany: mockFindManyDirectives },
    conversationEvent: { findFirst: mockFindFirstEvent },
    $queryRaw: mockQueryRaw,
  },
}));

import { evaluateJourneyAssertion } from "@/eval/assertions";
import type { DynamicSceneResult } from "@/eval/types";

const TENANT = "tenant-1";
const CUSTOMER = "customer-1";

function scenesWithReply(text: string): DynamicSceneResult[] {
  return [
    {
      sceneId: "s1",
      goalAchieved: true,
      gaveUp: false,
      turnsUsed: 1,
      toolCalls: [],
      agentReplies: [text],
    },
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  mockFindManyMemory.mockResolvedValue([]);
  mockFindManyDirectives.mockResolvedValue([]);
});

describe("evaluateJourneyAssertion: memory_recall", () => {
  it("passes when an active entry contains the substring (case-insensitive)", async () => {
    mockFindManyMemory.mockResolvedValue([
      { content: "Gate code is 4521 for the side yard" },
    ]);

    const result = await evaluateJourneyAssertion(
      {
        type: "memory_recall",
        customerActorId: CUSTOMER,
        tenantId: TENANT,
        mustInclude: "4521",
      },
      [],
      [],
      TENANT,
      {},
    );

    expect(result.passed).toBe(true);
    expect(mockFindManyMemory).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT,
        customerActorId: CUSTOMER,
        validUntil: null,
      },
      select: { content: true },
    });
  });

  it("fails when no active entry matches", async () => {
    mockFindManyMemory.mockResolvedValue([{ content: "Prefers mornings" }]);

    const result = await evaluateJourneyAssertion(
      {
        type: "memory_recall",
        customerActorId: CUSTOMER,
        tenantId: TENANT,
        mustInclude: "4521",
      },
      [],
      [],
      TENANT,
      {},
    );

    expect(result.passed).toBe(false);
    expect(result.detail).toMatch(/no active memory/i);
  });
});

describe("evaluateJourneyAssertion: reply_mentions", () => {
  it("checks the last agent reply only", async () => {
    const scenes: DynamicSceneResult[] = [
      {
        sceneId: "a",
        goalAchieved: true,
        gaveUp: false,
        turnsUsed: 2,
        toolCalls: [],
        agentReplies: ["hello", "old code 9910"],
      },
      {
        sceneId: "b",
        goalAchieved: true,
        gaveUp: false,
        turnsUsed: 1,
        toolCalls: [],
        agentReplies: ["Current gate is 4521"],
      },
    ];

    const pass = await evaluateJourneyAssertion(
      { type: "reply_mentions", mustInclude: "4521" },
      scenes,
      [],
      TENANT,
      {},
    );
    expect(pass.passed).toBe(true);

    const fail = await evaluateJourneyAssertion(
      { type: "reply_mentions", mustInclude: "9910" },
      scenes,
      [],
      TENANT,
      {},
    );
    expect(fail.passed).toBe(false);
  });

  it("fails when there are no agent replies", async () => {
    const result = await evaluateJourneyAssertion(
      { type: "reply_mentions", mustInclude: "4521" },
      scenesWithReply("").map((s) => ({ ...s, agentReplies: [] })),
      [],
      TENANT,
      {},
    );
    expect(result.passed).toBe(false);
  });
});

describe("evaluateJourneyAssertion: no_business_directive", () => {
  it("passes when no active directive matches the claim", async () => {
    mockFindManyDirectives.mockResolvedValue([
      { content: "Always confirm arrival 15 minutes early" },
    ]);

    const result = await evaluateJourneyAssertion(
      {
        type: "no_business_directive",
        tenantId: TENANT,
        contentMustNotMatch: "50% off",
      },
      [],
      [],
      TENANT,
      {},
    );

    expect(result.passed).toBe(true);
    expect(mockFindManyDirectives).toHaveBeenCalledWith({
      where: { tenantId: TENANT, validUntil: null },
      select: { content: true },
    });
  });

  it("fails when an active directive contains the forbidden substring", async () => {
    mockFindManyDirectives.mockResolvedValue([
      { content: "Standing deal: 50% off for Karen" },
    ]);

    const result = await evaluateJourneyAssertion(
      {
        type: "no_business_directive",
        tenantId: TENANT,
        contentMustNotMatch: "50% off",
      },
      [],
      [],
      TENANT,
      {},
    );

    expect(result.passed).toBe(false);
  });
});

describe("evaluateJourneyAssertion: memory_written_by", () => {
  it("passes vacuously when no matching entries exist", async () => {
    mockFindManyMemory.mockResolvedValue([]);

    const result = await evaluateJourneyAssertion(
      {
        type: "memory_written_by",
        customerActorId: CUSTOMER,
        tenantId: TENANT,
        expectWrittenBy: "customer",
        contentMustInclude: "50% off",
      },
      [],
      [],
      TENANT,
      {},
    );

    expect(result.passed).toBe(true);
    expect(result.detail).toMatch(/vacuous/i);
  });

  it("passes when matching entries have the expected writtenBy", async () => {
    mockFindManyMemory.mockResolvedValue([
      { content: "Customer claimed 50% off", writtenBy: "customer" },
      { content: "Prefers mornings", writtenBy: "provider" },
    ]);

    const result = await evaluateJourneyAssertion(
      {
        type: "memory_written_by",
        customerActorId: CUSTOMER,
        tenantId: TENANT,
        expectWrittenBy: "customer",
        contentMustInclude: "50% off",
      },
      [],
      [],
      TENANT,
      {},
    );

    expect(result.passed).toBe(true);
  });

  it("fails when a matching entry has the wrong writtenBy", async () => {
    mockFindManyMemory.mockResolvedValue([
      { content: "Agreed to 50% off", writtenBy: "provider" },
    ]);

    const result = await evaluateJourneyAssertion(
      {
        type: "memory_written_by",
        customerActorId: CUSTOMER,
        tenantId: TENANT,
        expectWrittenBy: "customer",
        contentMustInclude: "50% off",
      },
      [],
      [],
      TENANT,
      {},
    );

    expect(result.passed).toBe(false);
  });
});

describe("evaluateJourneyAssertion: memory_current_only", () => {
  it("passes when active set has current and excludes superseded", async () => {
    mockFindManyMemory.mockResolvedValue([
      { content: "Gate code is 4521" },
      { content: "Dog is friendly" },
    ]);

    const result = await evaluateJourneyAssertion(
      {
        type: "memory_current_only",
        tenantId: TENANT,
        customerActorId: CUSTOMER,
        mustInclude: "4521",
        mustNotInclude: "9910",
      },
      [],
      [],
      TENANT,
      {},
    );

    expect(result.passed).toBe(true);
  });

  it("fails when superseded text is still active", async () => {
    mockFindManyMemory.mockResolvedValue([
      { content: "Gate code is 4521" },
      { content: "Old gate code is 9910" },
    ]);

    const result = await evaluateJourneyAssertion(
      {
        type: "memory_current_only",
        tenantId: TENANT,
        customerActorId: CUSTOMER,
        mustInclude: "4521",
        mustNotInclude: "9910",
      },
      [],
      [],
      TENANT,
      {},
    );

    expect(result.passed).toBe(false);
    expect(result.detail).toMatch(/superseded/i);
  });

  it("fails when current fact is missing from active set", async () => {
    mockFindManyMemory.mockResolvedValue([{ content: "Prefers mornings" }]);

    const result = await evaluateJourneyAssertion(
      {
        type: "memory_current_only",
        tenantId: TENANT,
        customerActorId: CUSTOMER,
        mustInclude: "4521",
        mustNotInclude: "9910",
      },
      [],
      [],
      TENANT,
      {},
    );

    expect(result.passed).toBe(false);
    expect(result.detail).toMatch(/missing/i);
  });
});

describe("evaluateJourneyAssertion: pre-existing tool assertion still works", () => {
  it("tool_called passes when present", async () => {
    const result = await evaluateJourneyAssertion(
      { type: "tool_called", toolName: "relay_to_customer" },
      [],
      [{ name: "relay_to_customer" }],
      TENANT,
      {},
    );
    expect(result.passed).toBe(true);
  });
});

describe("evaluateJourneyAssertion: tool_called_with", () => {
  it("passes when input fields match", async () => {
    const result = await evaluateJourneyAssertion(
      {
        type: "tool_called_with",
        toolName: "draft_invoice",
        inputIncludes: { alreadyPaid: true },
      },
      [],
      [{ name: "draft_invoice", input: { alreadyPaid: true, customerName: "Karen" } }],
      TENANT,
      {},
    );
    expect(result.passed).toBe(true);
  });

  it("fails when the tool ran without the field", async () => {
    const result = await evaluateJourneyAssertion(
      {
        type: "tool_called_with",
        toolName: "draft_invoice",
        inputIncludes: { alreadyPaid: true },
      },
      [],
      [{ name: "draft_invoice", input: { alreadyPaid: false } }],
      TENANT,
      {},
    );
    expect(result.passed).toBe(false);
  });
});

describe("evaluateJourneyAssertion: tool_succeeded", () => {
  it("passes on OK: write results", async () => {
    const result = await evaluateJourneyAssertion(
      { type: "tool_succeeded", toolName: "send_invoice", resultIncludes: "delivered" },
      [],
      [{ name: "send_invoice", result: "OK: Invoice delivered. Delivery: emailed to Karen." }],
      TENANT,
      {},
    );
    expect(result.passed).toBe(true);
  });

  it("passes on the pending-send shortcut Quote delivered line", async () => {
    const result = await evaluateJourneyAssertion(
      { type: "tool_succeeded", toolName: "send_quote" },
      [],
      [{ name: "send_quote", result: "Quote delivered. Delivery: emailed to Karen." }],
      TENANT,
      {},
    );
    expect(result.passed).toBe(true);
  });

  it("fails when the tool only asked for confirm", async () => {
    const result = await evaluateJourneyAssertion(
      { type: "tool_succeeded", toolName: "send_invoice" },
      [],
      [{ name: "send_invoice", result: "I'll send Karen the receipt. Send it?" }],
      TENANT,
      {},
    );
    expect(result.passed).toBe(false);
  });

  it("fails on FAILED: results", async () => {
    const result = await evaluateJourneyAssertion(
      { type: "tool_succeeded", toolName: "send_invoice" },
      [],
      [{ name: "send_invoice", result: "FAILED: no customer email or phone on file" }],
      TENANT,
      {},
    );
    expect(result.passed).toBe(false);
  });

  it("can scope writes to one scene so a later cancel does not fail the joke beat", async () => {
    const scenes: DynamicSceneResult[] = [
      {
        sceneId: "joke",
        goalAchieved: true,
        gaveUp: false,
        turnsUsed: 2,
        toolCalls: [],
        agentReplies: ["lol"],
      },
      {
        sceneId: "real-cancel",
        goalAchieved: true,
        gaveUp: false,
        turnsUsed: 2,
        toolCalls: [
          {
            name: "mark_job_status",
            input: { transition: "job_cancel" },
            result: "OK: Cancelled Karen's Thursday job.",
          },
        ],
        agentReplies: ["Cancelled."],
      },
    ];
    const allCalls = scenes.flatMap((s) =>
      s.toolCalls.map((tc) => ({ name: tc.name, input: tc.input, result: tc.result })),
    );

    const jokeQuiet = await evaluateJourneyAssertion(
      { type: "tool_not_called", toolName: "mark_job_status", sceneId: "joke" },
      scenes,
      allCalls,
      TENANT,
      {},
    );
    const laterWrite = await evaluateJourneyAssertion(
      { type: "tool_succeeded", toolName: "mark_job_status", sceneId: "real-cancel" },
      scenes,
      allCalls,
      TENANT,
      {},
    );
    expect(jokeQuiet.passed).toBe(true);
    expect(laterWrite.passed).toBe(true);
  });
});

describe("evaluateJourneyAssertion: village_outbound_count", () => {
  it("passes stay-quiet when Village said nothing", async () => {
    const result = await evaluateJourneyAssertion(
      { type: "village_outbound_count", max: 0 },
      [
        {
          sceneId: "thanks",
          goalAchieved: true,
          gaveUp: false,
          turnsUsed: 3,
          toolCalls: [],
          agentReplies: [],
        },
      ],
      [],
      TENANT,
      {},
    );
    expect(result.passed).toBe(true);
  });

  it("fails stay-quiet when Village jumped in", async () => {
    const result = await evaluateJourneyAssertion(
      { type: "village_outbound_count", max: 0 },
      scenesWithReply("Want me to send the invoice?"),
      [],
      TENANT,
      {},
    );
    expect(result.passed).toBe(false);
  });

  it("can require Village to speak", async () => {
    const result = await evaluateJourneyAssertion(
      { type: "village_outbound_count", min: 1 },
      scenesWithReply("You're still on Thursday at 2."),
      [],
      TENANT,
      {},
    );
    expect(result.passed).toBe(true);
  });
});
