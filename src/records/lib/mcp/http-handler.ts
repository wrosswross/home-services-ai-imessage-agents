import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { verifyMcpAccessToken } from "@/records/lib/mcp/auth";
import { MCP_SCOPES } from "@/records/lib/mcp/env";
import { registerMcpTools } from "@/records/lib/mcp/register-tools";
import { createSetupMcpHandler } from "@/records/lib/mcp/intake-handler";
import { VILLAGE_MCP_INSTRUCTIONS } from "@/records/lib/mcp/server-instructions";

const handler = createMcpHandler(
  (server) => {
    registerMcpTools(server);
  },
  {
    serverInfo: {
      name: "village",
      version: "1.0.0",
    },
    instructions: VILLAGE_MCP_INSTRUCTIONS,
  },
  {
    basePath: "/api/mcp",
    maxDuration: 60,
    verboseLogs: process.env.NODE_ENV !== "production",
  },
);

const signedInOnlyHandler = withMcpAuth(handler, verifyMcpAccessToken, {
  required: true,
  requiredScopes: [MCP_SCOPES.read],
  resourceMetadataPath: "/.well-known/oauth-protected-resource",
});

const openSetupHandler = createSetupMcpHandler({
  basePath: "/api/mcp",
  resourceMetadataPath: "/.well-known/oauth-protected-resource",
  serverName: "village",
  version: "1.1.0",
});

/** MCP_OPEN_SETUP=1 lets new pros connect and set up before signing in. */
export function isOpenSetupEnabled(): boolean {
  return process.env.MCP_OPEN_SETUP === "1" || process.env.MCP_OPEN_SETUP === "true";
}

export async function mcpAuthHandler(req: Request): Promise<Response> {
  return isOpenSetupEnabled() ? openSetupHandler(req) : signedInOnlyHandler(req);
}
