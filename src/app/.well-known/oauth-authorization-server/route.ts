import { NextResponse, type NextRequest } from "next/server";
import { getStytchDomain } from "@/records/lib/mcp/env";

function cors(response: NextResponse) {
  response.headers.set("Access-Control-Allow-Origin", "*");
  response.headers.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  response.headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  return response;
}

export async function OPTIONS() {
  return cors(new NextResponse(null, { status: 204 }));
}

/**
 * Proxy Stytch Authorization Server Metadata (RFC 8414) so MCP clients that
 * discover ASM via this origin still learn Stytch endpoints.
 */
export async function GET(_request: NextRequest) {
  const domain = getStytchDomain();
  const upstream = `${domain}/.well-known/oauth-authorization-server`;

  try {
    const res = await fetch(upstream, {
      headers: { Accept: "application/json" },
      next: { revalidate: 300 },
    });
    if (!res.ok) {
      return cors(
        NextResponse.json(
          {
            error: "authorization_server_unavailable",
            authorization_server: domain,
          },
          { status: 502 },
        ),
      );
    }
    const data = (await res.json()) as Record<string, unknown>;
    return cors(NextResponse.json(data));
  } catch {
    return cors(
      NextResponse.json(
        {
          error: "authorization_server_unavailable",
          authorization_server: domain,
        },
        { status: 502 },
      ),
    );
  }
}
