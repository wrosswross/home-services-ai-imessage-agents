import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindMany = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: {
      findMany: mockFindMany,
    },
  },
}));

import { loadConversationHistory, replayToolUseId } from "@/agents/shared/history";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("loadConversationHistory", () => {
  it("keeps tool_result text when the assistant body is empty", async () => {
    // findMany is ordered createdAt desc; loader reverses to chronological.
    mockFindMany.mockResolvedValue([
      {
        direction: "outbound",
        body: null,
        toolCalls: [
          {
            id: "tool-1",
            name: "get_crew_costs",
            input: { window: "last_30_days" },
            result: "Crew costs: $246.25\nDays with activity:\n  - Aug 3: $246.25",
            ui: { kind: "chart" },
          },
        ],
      },
      {
        direction: "inbound",
        body: "how much did crew cost?",
        toolCalls: [],
      },
    ]);

    const history = await loadConversationHistory("conv-1", 40);

    expect(history).toEqual(
      expect.arrayContaining([
        { role: "user", content: "how much did crew cost?" },
        expect.objectContaining({
          role: "assistant",
          content: [
            expect.objectContaining({
              type: "tool_use",
              name: "get_crew_costs",
            }),
          ],
        }),
        expect.objectContaining({
          role: "user",
          content: [
            expect.objectContaining({
              type: "tool_result",
              content: expect.stringContaining("$246.25"),
            }),
          ],
        }),
      ]),
    );
    // No final assistant text when body was null.
    expect(history.filter((m) => m.role === "assistant" && typeof m.content === "string")).toHaveLength(
      0,
    );
  });

  it("labels group history with speaker roles and timestamps", async () => {
    mockFindMany.mockResolvedValue([
      {
        direction: "inbound",
        body: "Can we plan for 2pm next Tuesday?",
        toolCalls: [],
        authorActorId: "provider-1",
        createdAt: new Date("2026-09-06T01:46:04.793Z"),
      },
      {
        direction: "inbound",
        body: "Whats the fee?",
        toolCalls: [],
        authorActorId: "customer-1",
        createdAt: new Date("2026-09-05T17:41:56.329Z"),
      },
    ]);

    const history = await loadConversationHistory("conv-group", 20, {
      participants: [
        { actorId: "provider-1", role: "provider", name: "Walter Reyes" },
        { actorId: "customer-1", role: "homeowner", name: "Charles Reyes" },
      ],
    });

    expect(history).toEqual([
      {
        role: "user",
        content:
          "[2026-09-05T17:41:56.329Z] Charles Reyes (homeowner): Whats the fee?",
      },
      {
        role: "user",
        content:
          "[2026-09-06T01:46:04.793Z] Walter Reyes (provider): Can we plan for 2pm next Tuesday?",
      },
    ]);
  });

  it("synthesizes tool_use.id when persisted calls omit it", async () => {
    mockFindMany.mockResolvedValue([
      {
        direction: "outbound",
        body: "done",
        toolCalls: [
          {
            name: "lookup_customer",
            input: { name: "Ada" },
            result: "Ada",
          },
        ],
      },
      {
        direction: "inbound",
        body: "who is Ada?",
        toolCalls: [],
      },
    ]);

    const history = await loadConversationHistory("conv-1", 40);
    const toolUse = history.find(
      (m) =>
        m.role === "assistant" &&
        Array.isArray(m.content) &&
        m.content.some((b) => typeof b === "object" && b !== null && "type" in b && b.type === "tool_use"),
    );
    const block = Array.isArray(toolUse?.content) ? toolUse.content[0] : null;
    expect(block).toMatchObject({
      type: "tool_use",
      id: "replay-lookup_customer-0",
      name: "lookup_customer",
    });
    const result = history.find(
      (m) =>
        m.role === "user" &&
        Array.isArray(m.content) &&
        m.content.some((b) => typeof b === "object" && b !== null && "type" in b && b.type === "tool_result"),
    );
    const resultBlock = Array.isArray(result?.content) ? result.content[0] : null;
    expect(resultBlock).toMatchObject({
      type: "tool_result",
      tool_use_id: "replay-lookup_customer-0",
    });
  });
});

describe("replayToolUseId", () => {
  it("keeps a real id and fills a missing one", () => {
    expect(replayToolUseId({ id: "tu_1", name: "x" }, 0)).toBe("tu_1");
    expect(replayToolUseId({ name: "lookup_customer" }, 2)).toBe("replay-lookup_customer-2");
  });
});
