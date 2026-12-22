import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// find_local_pros was rewritten in to dispatch to a durable Inngest
// pipeline or run a synchronous fallback (eval). These tests cover
// the tool handler's deterministic contract: input coercion, recovery of a
// missing location/searchBrief from recent conversation messages, and the
// production dispatch path. The end-to-end search pipeline itself is exercised
// by the eval runner against the live Places API, not here.

const mockMessagesFindMany = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const mockInngestSend = vi.hoisted(() => vi.fn().mockResolvedValue({ ids: ["evt-1"] }));

vi.mock("@/lib/inngest", () => ({
  inngest: { send: mockInngestSend },
}));

vi.mock("@/lib/claude", () => ({
  callClaude: vi.fn(),
  CLAUDE_MAIN_AGENT: "claude-sonnet-4-6",
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: { findMany: mockMessagesFindMany },
  },
}));

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn().mockReturnValue({
    conversationId: "conv-1", tenantId: "t-1", actorId: "a-1",
    mode: "homeowner_dm", channel: "sms", role: "homeowner",
    participants: [], scopedToProviderProfileId: null,
  }),
  ctxStore: { run: vi.fn((_, fn) => fn()) },
}));

vi.mock("@/lib/env", () => ({
  env: {
    GOOGLE_PLACES_API_KEY: undefined,
    BLOOIO_DEFAULT_NUMBER: "+14041000005",
    APP_URL: "https://village.example.com",
    NODE_ENV: "test",
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { findLocalPros } from "@/lib/tools/homeowner/find-local-pros";

const callHandler = (input: unknown) =>
  (findLocalPros.handler as (i: unknown, o: unknown) => Promise<string>)(input, {});

beforeEach(() => {
  vi.clearAllMocks();
  mockMessagesFindMany.mockResolvedValue([]);
  // Default: production path (not eval), so the tool dispatches to Inngest.
  delete process.env.EVAL_MODE;
});

afterEach(() => vi.clearAllMocks());

describe("findLocalPros input handling", () => {
  it("asks for a location when none is given and none can be recovered", async () => {
    const result = await callHandler({ searchBrief: "fix my fence" });
    expect(result).toMatch(/city, neighborhood, or zip/i);
    expect(mockInngestSend).not.toHaveBeenCalled();
  });

  it("asks for a description when searchBrief is missing and none can be recovered", async () => {
    const result = await callHandler({ location: "30301" });
    expect(result).toMatch(/what you need done/i);
    expect(mockInngestSend).not.toHaveBeenCalled();
  });

  it("recovers a zip from recent inbound messages when location is omitted", async () => {
    mockMessagesFindMany.mockResolvedValueOnce([
      { body: "im in decatur 30030" },
      { body: "my driveway is covered in algae" },
    ]);

    const result = await callHandler({ searchBrief: "pressure wash driveway" });

    // Recovered location -> dispatches to the Inngest pipeline (production path).
    expect(mockInngestSend).toHaveBeenCalledTimes(1);
    const event = mockInngestSend.mock.calls[0]![0] as {
      name: string;
      data: { location: string; searchBrief: string };
    };
    expect(event.name).toBe("comms/provider-search.requested");
    expect(event.data.location).toBe("30030");
    expect(result).toMatch(/searching for providers/i);
  });

  it("recovers a 'City, ST' location when no zip is present", async () => {
    mockMessagesFindMany.mockResolvedValueOnce([
      { body: "I'm over in Decatur, GA and need help" },
    ]);

    await callHandler({ searchBrief: "gutter cleaning" });

    const event = mockInngestSend.mock.calls[0]![0] as { data: { location: string } };
    expect(event.data.location).toBe("Decatur, GA");
  });

  it("recovers a searchBrief from recent messages when only location is passed", async () => {
    mockMessagesFindMany.mockResolvedValueOnce([
      { body: "my back fence is falling apart" },
    ]);

    await callHandler({ location: "30309" });

    const event = mockInngestSend.mock.calls[0]![0] as { data: { searchBrief: string } };
    expect(event.data.searchBrief).toContain("fence");
  });

  it("dispatches to Inngest with both params when given directly", async () => {
    const result = await callHandler({
      searchBrief: "house washing, north side has algae",
      location: "Sandy Springs, GA",
    });

    expect(mockInngestSend).toHaveBeenCalledTimes(1);
    const event = mockInngestSend.mock.calls[0]![0] as {
      data: { location: string; searchBrief: string };
    };
    expect(event.data.location).toBe("Sandy Springs, GA");
    expect(event.data.searchBrief).toContain("algae");
    expect(result).toMatch(/Sandy Springs, GA/);
  });

  it("trims whitespace-only params and treats them as missing", async () => {
    const result = await callHandler({ searchBrief: "   ", location: "   " });
    expect(result).toMatch(/city, neighborhood, or zip/i);
    expect(mockInngestSend).not.toHaveBeenCalled();
  });
});
