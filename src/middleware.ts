import { NextRequest, NextResponse } from "next/server";

import { env } from "@/lib/env";

// Server-to-server calls from the records side attach this HMAC signature
// header. Presence is checked here so unsigned browser traffic
// never reaches /api/inbox in production; cryptographic verification happens
// in resolveInboxTenantId (Node.js runtime).
const INTERNAL_SIGNATURE_HEADER = "x-village-internal-signature";

export function middleware(req: NextRequest): NextResponse {
  if (env.NODE_ENV !== "production") {
    return NextResponse.next();
  }

  const { pathname } = req.nextUrl;

  // The tenant-switching harness is a development tool only.
  if (pathname.startsWith("/api/dev/tenant")) {
    return new NextResponse("Not found", { status: 404 });
  }

  if (pathname.startsWith("/api/inbox")) {
    if (!req.headers.get(INTERNAL_SIGNATURE_HEADER)) {
      return new NextResponse("Authentication required", {
        status: 401,
        headers: { "Cache-Control": "no-store" },
      });
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/api/inbox/:path*", "/api/dev/tenant"],
};
