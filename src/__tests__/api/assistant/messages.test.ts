import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRunProviderAgent = vi.hoisted(() => vi.fn());
const mockBlooioSend = vi.hoisted(() => vi.fn());

vi.mock("@/lib/env", () => ({
  env: { NODE_ENV: "test", COMMS_INTERNAL_SECRET: undefined },
}));

vi.mock("@/lib/resolver", () => ({
  resolveAppSessionContext: vi.fn(),
}));

vi.mock("@/agents/provider/run", () => ({
  runProviderAgent: mockRunProviderAgent,
}));

vi.mock("@/lib/assistant/chat-turn", () => ({
  persistAppInbound: vi.fn(async () => "inbound-msg-1"),
  finalizeAppChatTurn: vi.fn(async () => undefined),
}));

// GUARDRAIL: the app-chat route must never dispatch Blooio for the agent's
// own reply: replies stream down SSE only.
vi.mock("@/lib/channels/blooio/adapter", () => ({
  blooioAdapter: { send: mockBlooioSend },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { resolveAppSessionContext } from "@/lib/resolver";
import { finalizeAppChatTurn } from "@/lib/assistant/chat-turn";
import { POST } from "@/app/api/assistant/sessions/[id]/messages/route";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";

const CTX = Object.freeze({
  conversationId: SESSION_ID,
  mode: "provider_dm" as const,
  channel: "app" as const,
  tenantId: TENANT_ID,
  actorId: "actor-1",
  role: "provider" as const,
  participants: Object.freeze([]),
  scopedToProviderProfileId: null,
});

function request(body: unknown) {
  return new Request(
    `http://localhost/api/assistant/sessions/${SESSION_ID}/messages`,
    {
      method: "POST",
      headers: {
        "X-Village-Tenant-Id": TENANT_ID,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    },
  );
}

const routeContext = { params: Promise.resolve({ id: SESSION_ID }) };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/assistant/sessions/[id]/messages", () => {
  it("streams tool events and the final text as a UI Message Stream, then persists", async () => {
    vi.mocked(resolveAppSessionContext).mockResolvedValue(CTX);
    mockRunProviderAgent.mockImplementation(
      async (_ctx, _body, opts: {
        onToolCall?: (name: string, input: unknown) => void;
        onToolResult?: (name: string, result: string, ui?: unknown) => void;
      }) => {
        opts.onToolCall?.("get_schedule", { day: "tomorrow" });
        opts.onToolResult?.("get_schedule", "2 jobs tomorrow", {
          kind: "todo_list",
          dateKey: "2026-09-02",
          dateLabel: "Wed, Sep 2",
          items: [],
        });
        return {
          text: "You have 2 jobs tomorrow.",
          toolCalls: [
            { id: "tu_1", name: "get_schedule", input: { day: "tomorrow" }, result: "2 jobs tomorrow" },
          ],
        };
      },
    );

    const res = await POST(
      request({
        messages: [
          {
            id: "m1",
            role: "user",
            parts: [{ type: "text", text: "What's on tomorrow?" }],
          },
        ],
      }),
      routeContext,
    );

    expect(res!.status).toBe(200);
    expect(res!.headers.get("content-type")).toContain("text/event-stream");
    expect(res!.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");

    const body = await res!.text();
    expect(body).toContain('"type":"tool-input-available"');
    expect(body).toContain('"toolName":"get_schedule"');
    expect(body).toContain('"type":"tool-output-available"');
    expect(body).toContain('"kind":"todo_list"');
    expect(body).toContain('"dateKey":"2026-09-02"');
    expect(body).toContain("You have 2 jobs tomorrow.");
    expect(body).toContain('"type":"finish"');

    expect(mockRunProviderAgent).toHaveBeenCalledWith(
      CTX,
      "What's on tomorrow?",
      expect.objectContaining({ purpose: "app_chat" }),
    );
    expect(finalizeAppChatTurn).toHaveBeenCalledTimes(1);
    expect(mockBlooioSend).not.toHaveBeenCalled();
  });

  it("returns 404 when the session does not resolve for the tenant", async () => {
    vi.mocked(resolveAppSessionContext).mockResolvedValue(null);

    const res = await POST(request({ text: "hello" }), routeContext);

    expect(res!.status).toBe(404);
    expect(mockRunProviderAgent).not.toHaveBeenCalled();
  });
});
