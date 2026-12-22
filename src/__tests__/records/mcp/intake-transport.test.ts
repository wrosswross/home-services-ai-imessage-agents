// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/records/lib/prisma", () => ({ prisma: {} }));

import { mcpIntakeHandler } from "@/records/lib/mcp/intake-handler";

// Drives the real mcp-handler transport (no stubs) through a session that
// never signs in, the way a new user's Claude would.
const URL_ = "https://village.example.com/api/mcp-intake/mcp";

function post(body: unknown, extraHeaders: Record<string, string> = {}): Request {
  return new Request(URL_, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
}

/** Streamable HTTP may answer as SSE; pull the JSON-RPC payload out either way. */
async function rpcResult(res: Response): Promise<{ result?: Record<string, unknown> }> {
  const text = await res.text();
  const data = text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .pop();
  return JSON.parse(data ?? text);
}

describe("intake connector over the real MCP transport", () => {
  beforeEach(() => {
    vi.stubEnv("MCP_RESOURCE_URL", "https://village.example.com/api/mcp");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("connects, lists tools and runs the open tool without signing in", async () => {
    const init = await mcpIntakeHandler(
      post({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
      }),
    );
    expect(init.status).toBe(200);
    const session = init.headers.get("mcp-session-id");
    const sessionHeader: Record<string, string> = session ? { "mcp-session-id": session } : {};

    const list = await rpcResult(
      await mcpIntakeHandler(post({ jsonrpc: "2.0", id: 2, method: "tools/list" }, sessionHeader)),
    );
    const names = ((list.result?.tools ?? []) as Array<{ name: string }>).map((t) => t.name);
    expect(names).toContain("start_business_setup");
    expect(names).toContain("list_jobs");
    expect(names).toContain("save_business_setup");

    const setup = await rpcResult(
      await mcpIntakeHandler(
        post(
          {
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "start_business_setup", arguments: {} },
          },
          sessionHeader,
        ),
      ),
    );
    const content = (setup.result?.content ?? []) as Array<{ text: string }>;
    const payload = JSON.parse(content[0]?.text ?? "{}");
    expect(payload.topics.length).toBeGreaterThan(3);
    expect(payload.nextSteps.join(" ")).toContain("get_business_snapshot");
    expect(payload.signupUrl).toBe("https://village.example.com/signup");

    const account = await mcpIntakeHandler(
      post(
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "list_jobs", arguments: {} },
        },
        sessionHeader,
      ),
    );
    expect(account.status).toBe(401);
    expect(account.headers.get("WWW-Authenticate")).toContain("resource_metadata=");
  });
});

describe("listed connector (/api/mcp) and MCP_OPEN_SETUP", () => {
  const MAIN = "https://village.example.com/api/mcp/mcp";
  const mainPost = (body: unknown) =>
    new Request(MAIN, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(body),
    });
  const initialize = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    },
  };

  beforeEach(() => {
    vi.stubEnv("MCP_RESOURCE_URL", "https://village.example.com/api/mcp");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("still requires sign-in to connect when the flag is off", async () => {
    const { mcpAuthHandler } = await import("@/records/lib/mcp/http-handler");
    const res = await mcpAuthHandler(mainPost(initialize));
    expect(res.status).toBe(401);
  });

  it("lets new pros connect and set up when the flag is on", async () => {
    vi.stubEnv("MCP_OPEN_SETUP", "1");
    const { mcpAuthHandler } = await import("@/records/lib/mcp/http-handler");
    expect((await mcpAuthHandler(mainPost(initialize))).status).toBe(200);

    const account = await mcpAuthHandler(
      mainPost({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "list_jobs", arguments: {} },
      }),
    );
    expect(account.status).toBe(401);
    expect(account.headers.get("WWW-Authenticate")).toContain(
      'resource_metadata="https://village.example.com/.well-known/oauth-protected-resource"',
    );
  });
});
