/**
 * Stable URL for the prototype intake connector (`/api/mcp-intake`).
 * mcp-handler serves Streamable HTTP at `${basePath}/mcp`, so rewrite the
 * pathname the same way `/api/mcp/route.ts` does.
 */
import { mcpIntakeHandler } from "@/records/lib/mcp/intake-handler";

const TRANSPORT_PATH = "/api/mcp-intake/mcp";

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
  return mcpIntakeHandler(rewriteToTransport(req));
}

export { handle as GET, handle as POST, handle as DELETE };
