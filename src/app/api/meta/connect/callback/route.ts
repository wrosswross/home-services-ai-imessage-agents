import { NextResponse, type NextRequest } from "next/server";

import {
  exchangeCodeForUserToken,
  exchangeForLongLivedUserToken,
  fetchMetaUser,
  metaConnectRedirectUri,
  readMetaAppConfig,
} from "@/records/lib/meta/connect/graph";
import { isMetaLeadAdsOnForProvider } from "@/records/lib/meta/rollout";
import {
  connectCookieOptions,
  META_CONNECT_COOKIE,
  newConnectNonce,
  openConnectSession,
  sealConnectSession,
  stateMatches,
} from "@/records/lib/meta/connect/session";

/**
 * Meta sends the browser back here with `code` and `state`. The state must
 * match the cookie's nonce. The code becomes a long-lived user token kept
 * only in the encrypted cookie until a Page is picked. Then back to the
 * Page step: the connect page for a link, the drawer on Get work for the owner.
 */
export async function GET(request: NextRequest) {
  const origin = request.nextUrl.origin;
  const session = openConnectSession(request.cookies.get(META_CONNECT_COOKIE)?.value);
  const params = request.nextUrl.searchParams;
  const home = (query: string) =>
    NextResponse.redirect(
      new URL(
        session?.mode === "link" && session.linkToken
          ? `/c/${encodeURIComponent(session.linkToken)}?${query}`
          : `/forms?metaConnect=${query.replace(/^step=/, "")}`,
        origin,
      ),
    );

  if (!session || !isMetaLeadAdsOnForProvider(session.providerProfileId)) {
    return NextResponse.redirect(new URL("/forms", origin));
  }
  if (!stateMatches(session, params.get("state"))) return home("error=signin");
  const code = params.get("code");
  // The person closed Meta's dialog or declined: back to the start, nothing saved.
  if (!code) return home("error=signin");

  const app = readMetaAppConfig();
  if (!app) return home("error=setup");

  let userToken: string;
  let userTokenExpiresAt: Date | null;
  let user: { id: string; name: string | null };
  try {
    const short = await exchangeCodeForUserToken({
      code,
      redirectUri: metaConnectRedirectUri(),
      app,
    });
    ({ token: userToken, expiresAt: userTokenExpiresAt } = await exchangeForLongLivedUserToken({
      userToken: short,
      app,
    }));
    user = await fetchMetaUser(userToken);
  } catch (err) {
    console.error("[meta-connect] sign-in exchange failed", {
      err: err instanceof Error ? err.message : "unknown",
    });
    return home("error=signin");
  }

  // A fresh nonce: the state Meta just echoed can't be replayed against this cookie.
  const next = {
    ...session,
    nonce: newConnectNonce(),
    userToken,
    userTokenExpiresAt: userTokenExpiresAt?.toISOString() ?? null,
    metaUserId: user.id,
    metaName: user.name,
  };
  const response = home("step=pages");
  response.cookies.set(META_CONNECT_COOKIE, sealConnectSession(next), connectCookieOptions());
  return response;
}
