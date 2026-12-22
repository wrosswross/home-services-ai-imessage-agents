import { NextResponse, type NextRequest } from "next/server";

import { requireQuickBooksOwner } from "@/records/lib/quickbooks/auth";
import { readQboAppConfig } from "@/records/lib/quickbooks/config";
import {
  openQboConnectSession,
  QBO_CONNECT_COOKIE,
  qboConnectCookieOptions,
  qboStateMatches,
} from "@/records/lib/quickbooks/connect-session";
import { saveConnectionFromCallback } from "@/records/lib/quickbooks/connection";
import { intuitTidOf } from "@/records/lib/quickbooks/intuit-tid";
import { exchangeAuthorizationCode, revokeToken } from "@/records/lib/quickbooks/oauth";
import { queueQuickBooksSync } from "@/records/lib/quickbooks/queue";

const REALM_ID = /^\d{1,32}$/;

/**
 * Intuit sends the browser back here with `code`, `state` and `realmId` (or
 * `error` when the owner cancels). The state must match the connect cookie,
 * and the cookie's business must be the one signed in. Then back to the
 * QuickBooks screen: the confirm screen for a new company, the connected
 * screen when the same company reconnects, "A different company" when the
 * owner picked another company after Village sent to the first.
 */
export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const params = request.nextUrl.searchParams;
  const session = openQboConnectSession(request.cookies.get(QBO_CONNECT_COOKIE)?.value);
  const back = (query: string) => {
    const response = NextResponse.redirect(new URL(`/settings/quickbooks${query}`, origin));
    response.cookies.set(QBO_CONNECT_COOKIE, "", qboConnectCookieOptions(0));
    return response;
  };

  if (!session) return back("?qbo=error");
  if (!qboStateMatches(session, params.get("state"))) return back("?qbo=error");
  // Cancelled or declined on Intuit's page: nothing saved, no error shown.
  if (params.get("error")) return back("");

  const owner = await requireQuickBooksOwner();
  if (owner instanceof NextResponse || owner.providerProfileId !== session.providerProfileId) {
    return back("?qbo=error");
  }
  const code = params.get("code");
  const realmId = params.get("realmId");
  if (!code || !realmId || !REALM_ID.test(realmId)) return back("?qbo=error");

  const app = readQboAppConfig();
  if (!app) return back("?qbo=setup");

  let tokens;
  try {
    tokens = await exchangeAuthorizationCode(app, code);
  } catch (err) {
    console.error("[quickbooks] code exchange failed", {
      err: err instanceof Error ? err.message : "unknown",
      intuitTid: intuitTidOf(err),
    });
    return back("?qbo=error");
  }

  let saved;
  try {
    saved = await saveConnectionFromCallback({
      providerProfileId: owner.providerProfileId,
      userId: owner.userId,
      realmId,
      environment: app.environment,
      tokens,
      timezone: owner.timezone,
    });
  } catch (err) {
    // Nothing stored the grant, so give it back rather than leave it live at Intuit.
    console.error("[quickbooks] saving the connection failed", {
      err: err instanceof Error ? err.message : "unknown",
    });
    await revokeToken(app, tokens.refreshToken);
    return back("?qbo=error");
  }
  if (!saved.ok) {
    // Another Village business sends to this company: give the grant back.
    await revokeToken(app, tokens.refreshToken);
    return back("?qbo=taken");
  }
  // Another company while the first one has matches: the screen asks first.
  if (saved.held) return back("");
  // The same company again: whatever queued while disconnected goes now.
  if (!saved.companyChanged) await queueQuickBooksSync(owner.providerProfileId, "reconnect");
  return back("?qbo=connected");
}
