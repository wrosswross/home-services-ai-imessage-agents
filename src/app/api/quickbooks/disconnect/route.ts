import { NextResponse, type NextRequest } from "next/server";

import { getAuthClaims, requireProviderProfileId } from "@/records/lib/auth/claims";
import { confirmIntuitDisconnect } from "@/records/lib/quickbooks/connection";
import { intuitTidOf } from "@/records/lib/quickbooks/intuit-tid";

const REALM_ID = /^\d{1,32}$/;

/**
 * The Disconnect URL in the Intuit app. Intuit sends the owner here after
 * they disconnect Village inside QuickBooks. It is not signed, so it only
 * checks with Intuit (confirmIntuitDisconnect) and then shows the QuickBooks
 * screen, which reads "Reconnect QuickBooks" once Intuit confirms.
 */
export async function GET(request: NextRequest) {
  const raw =
    request.nextUrl.searchParams.get("realmId") ?? request.nextUrl.searchParams.get("realmid");
  const realmId = raw && REALM_ID.test(raw) ? raw : null;
  let providerProfileId: string | null = null;
  if (!realmId) {
    const auth = await getAuthClaims();
    if (auth) {
      try {
        providerProfileId = await requireProviderProfileId(auth.userId, auth.claims);
      } catch {
        providerProfileId = null;
      }
    }
  }
  try {
    await confirmIntuitDisconnect({ realmId, providerProfileId });
  } catch (err) {
    console.error("[quickbooks] disconnect check failed", {
      err: err instanceof Error ? err.message : "unknown",
      intuitTid: intuitTidOf(err),
    });
  }
  return NextResponse.redirect(new URL("/settings/quickbooks", request.nextUrl.origin));
}
