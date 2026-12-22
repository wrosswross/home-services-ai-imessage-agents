import { NextResponse, type NextRequest } from "next/server";
import { getMcpIntakeResourceUrl, getStytchDomain, MCP_SCOPES_SUPPORTED } from "@/records/lib/mcp/env";

function cors(response: NextResponse) {
  response.headers.set("Access-Control-Allow-Origin", "*");
  response.headers.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  response.headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
  return response;
}

export async function OPTIONS() {
  return cors(new NextResponse(null, { status: 204 }));
}

/** RFC 9728 metadata for the intake connector (`/api/mcp-intake`). */
export async function GET(request: NextRequest) {
  return cors(
    NextResponse.json({
      resource: getMcpIntakeResourceUrl(request.url),
      authorization_servers: [getStytchDomain()],
      scopes_supported: [...MCP_SCOPES_SUPPORTED],
      bearer_methods_supported: ["header"],
    }),
  );
}
