import { NextResponse, type NextRequest } from "next/server";

import { prisma } from "@/records/lib/prisma";
import { requireMetaOwner } from "@/records/lib/meta/connect/auth";
import {
  buildLoginDialogUrl,
  metaConnectRedirectUri,
  readMetaAppConfig,
} from "@/records/lib/meta/connect/graph";
import { findConnectLink, linkState } from "@/records/lib/meta/connect/links";
import { isMetaLeadAdsOnForProvider } from "@/records/lib/meta/rollout";
import {
  connectCookieOptions,
  META_CONNECT_COOKIE,
  META_CONNECT_SESSION_SECONDS,
  newConnectNonce,
  sealConnectSession,
  type MetaConnectSession,
} from "@/records/lib/meta/connect/session";

/**
 * Sends the browser to Meta's Facebook Login for Business dialog.
 * `?link=<token>`: the connector from a connect link (no Village login).
 * No link: the signed-in owner ("Connect Facebook" in the drawer).
 * The callback URL must be in the app's Valid OAuth Redirect URIs.
 */

export async function GET(request: NextRequest) {
  const app = readMetaAppConfig();
  const linkToken = request.nextUrl.searchParams.get("link");
  const back = (path: string) => NextResponse.redirect(new URL(path, request.nextUrl.origin));
  if (!app) {
    console.error("[meta-connect] META_APP_ID, META_APP_SECRET or META_LOGIN_CONFIG_ID is not set");
    return linkToken
      ? back(`/c/${encodeURIComponent(linkToken)}?error=setup`)
      : back("/forms?metaConnect=error");
  }

  let session: MetaConnectSession;
  const exp = Math.floor(Date.now() / 1000) + META_CONNECT_SESSION_SECONDS;
  if (linkToken) {
    const link = await findConnectLink(linkToken);
    if (
      !link ||
      linkState(link) !== "open" ||
      !isMetaLeadAdsOnForProvider(link.providerProfileId)
    ) {
      return back(`/c/${encodeURIComponent(linkToken)}`);
    }
    session = {
      v: 1,
      nonce: newConnectNonce(),
      mode: "link",
      providerProfileId: link.providerProfileId,
      linkId: link.id,
      linkToken,
      userToken: null,
      metaUserId: null,
      metaName: null,
      connectionId: null,
      exp,
    };
  } else {
    const owner = await requireMetaOwner();
    if (owner instanceof NextResponse) return back("/forms");
    const connection = await prisma.metaPageConnection.findUnique({
      where: { providerProfileId: owner.providerProfileId },
      select: { id: true },
    });
    session = {
      v: 1,
      nonce: newConnectNonce(),
      mode: "owner",
      providerProfileId: owner.providerProfileId,
      linkId: null,
      linkToken: null,
      userToken: null,
      metaUserId: null,
      metaName: null,
      connectionId: connection?.id ?? null,
      exp,
    };
  }

  let sealed: string;
  try {
    sealed = sealConnectSession(session);
  } catch {
    console.error("[meta-connect] META_TOKEN_KEY is not set or invalid");
    return linkToken
      ? back(`/c/${encodeURIComponent(linkToken)}?error=setup`)
      : back("/forms?metaConnect=error");
  }
  const response = NextResponse.redirect(
    buildLoginDialogUrl({
      appId: app.appId,
      configId: app.configId,
      redirectUri: metaConnectRedirectUri(),
      state: session.nonce,
    }),
  );
  response.cookies.set(META_CONNECT_COOKIE, sealed, connectCookieOptions());
  return response;
}
