import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const verifyMcpAccessToken = vi.fn();

vi.mock("@/records/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/records/lib/mcp/auth", () => ({
  verifyMcpAccessToken: (...a: unknown[]) => verifyMcpAccessToken(...a),
}));
// The real MCP transport is out of scope here: a pass-through stub shows which
// requests the intake gate lets through.
vi.mock("mcp-handler", () => ({
  createMcpHandler: () => async () => new Response("passed-through"),
  withMcpAuth: (handler: (req: Request) => Promise<Response>) => handler,
}));

import { callsAccountTool, mcpIntakeHandler, signInChallenge } from "@/records/lib/mcp/intake-handler";

const URL_ = "https://village.example.com/api/mcp-intake/mcp";

function rpc(body: unknown, token?: string): Request {
  return new Request(URL_, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

const call = (name: string) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name, arguments: {} },
});

describe("intake connector gate", () => {
  beforeEach(() => {
    verifyMcpAccessToken.mockReset();
    vi.stubEnv("MCP_RESOURCE_URL", "https://village.example.com/api/mcp");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("knows which calls need an account", () => {
    expect(callsAccountTool(call("start_business_setup"))).toBe(false);
    expect(callsAccountTool(call("save_setup_draft"))).toBe(false);
    expect(callsAccountTool(call("save_business_setup"))).toBe(true);
    expect(callsAccountTool(call("list_jobs"))).toBe(true);
    expect(callsAccountTool({ jsonrpc: "2.0", id: 1, method: "tools/list" })).toBe(false);
    expect(callsAccountTool([call("start_business_setup"), call("draft_quote")])).toBe(true);
    expect(callsAccountTool(null)).toBe(false);
  });

  it("lets anyone connect, list tools and run the open setup tool", async () => {
    verifyMcpAccessToken.mockResolvedValue(undefined);
    for (const body of [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      call("start_business_setup"),
    ]) {
      const res = await mcpIntakeHandler(rpc(body));
      expect(await res.text()).toBe("passed-through");
    }
  });

  it("asks for sign-in when an account tool is called without a token", async () => {
    verifyMcpAccessToken.mockResolvedValue(undefined);
    const res = await mcpIntakeHandler(rpc(call("list_jobs")));
    expect(res.status).toBe(401);
    const challenge = res.headers.get("WWW-Authenticate") ?? "";
    expect(challenge).toContain('error="invalid_token"');
    expect(challenge).toContain(
      'resource_metadata="https://village.example.com/.well-known/oauth-protected-resource/api/mcp-intake"',
    );
    expect(challenge).toContain('scope="village:read village:write"');
  });

  it("runs account tools once the client has signed in", async () => {
    verifyMcpAccessToken.mockResolvedValue({ token: "t", clientId: "c", scopes: ["village:read"] });
    const res = await mcpIntakeHandler(rpc(call("list_jobs"), "t"));
    expect(await res.text()).toBe("passed-through");
    expect(verifyMcpAccessToken).toHaveBeenCalledWith(expect.any(Request), "t");
  });

  it("builds the challenge from the configured resource, not the request host", () => {
    const res = signInChallenge("https://preview.example.vercel.app/api/mcp-intake/mcp");
    expect(res.headers.get("WWW-Authenticate")).toContain(
      "https://village.example.com/.well-known/oauth-protected-resource/api/mcp-intake",
    );
  });
});
