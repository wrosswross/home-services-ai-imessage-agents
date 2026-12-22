/**
 * Stable connector URL for Claude / ChatGPT / MCP Inspector (`/api/mcp`).
 *
 * mcp-handler only serves Streamable HTTP at `${basePath}/mcp` → `/api/mcp/mcp`.
 * Authenticated POSTs to `/api/mcp` otherwise get a bare "Not found" 404.
 * Rewrite the pathname so the public connector URL works.
 */
import { mcpAuthHandler } from "@/records/lib/mcp/http-handler";

const TRANSPORT_PATH = "/api/mcp/mcp";

function rewriteToTransport(req: Request): Request {
  const url = new URL(req.url);
  if (url.pathname === TRANSPORT_PATH) {
    return req;
  }
  url.pathname = TRANSPORT_PATH;

  // Preserve body for POST/DELETE; duplex is required when body is a stream.
  const init: RequestInit & { duplex?: "half" } = {
    method: req.method,
    headers: req.headers,
  };
  if (req.body) {
    init.body = req.body;
    init.duplex = "half";
  }
  return new Request(url, init);
}

async function handle(req: Request): Promise<Response> {
  return mcpAuthHandler(rewriteToTransport(req));
}

export { handle as GET, handle as POST, handle as DELETE };
