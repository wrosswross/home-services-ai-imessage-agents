import { NextResponse, type NextRequest } from "next/server";

import { requireQuickBooksOwner } from "@/records/lib/quickbooks/auth";
import { readQboAppConfig } from "@/records/lib/quickbooks/config";
import {
  newConnectNonce,
  QBO_CONNECT_COOKIE,
  QBO_CONNECT_SESSION_SECONDS,
  qboConnectCookieOptions,
  sealQboConnectSession,
} from "@/records/lib/quickbooks/connect-session";
import { buildAuthorizeUrl } from "@/records/lib/quickbooks/oauth";

/**
 * "Connect QuickBooks" and "Reconnect QuickBooks": sends the browser to
 * Intuit's sign-in and company pick. The callback URL is QBO_REDIRECT_URI,
 * which must be listed under Redirect URIs in the Intuit app.
 */
export async function GET(request: NextRequest) {
  const back = (query: string) =>
    NextResponse.redirect(new URL(`/settings/quickbooks${query}`, request.nextUrl.origin));
  const owner = await requireQuickBooksOwner();
  if (owner instanceof NextResponse) {
    return NextResponse.redirect(new URL("/settings", request.nextUrl.origin));
  }
  const app = readQboAppConfig();
  if (!app) {
    console.error("[quickbooks] QBO_CLIENT_ID or QBO_CLIENT_SECRET is not set");
    return back("?qbo=setup");
  }
  const nonce = newConnectNonce();
  let sealed: string;
  try {
    sealed = sealQboConnectSession({
      v: 1,
      nonce,
      providerProfileId: owner.providerProfileId,
      userId: owner.userId,
      exp: Math.floor(Date.now() / 1000) + QBO_CONNECT_SESSION_SECONDS,
    });
  } catch {
    console.error("[quickbooks] QBO_TOKEN_KEY is not set or invalid");
    return back("?qbo=setup");
  }
  const response = NextResponse.redirect(await buildAuthorizeUrl(app, nonce));
  response.cookies.set(QBO_CONNECT_COOKIE, sealed, qboConnectCookieOptions());
  return response;
}
