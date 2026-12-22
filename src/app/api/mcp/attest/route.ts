import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/records/lib/supabase/server";
import { attestSupabaseAccessToken } from "@/records/lib/mcp/stytch-attest";

/**
 * Exchange the current Supabase session for a Stytch session (Trusted Auth).
 * Returns tokens for the frontend SDK to hydrate via updateSession + authenticate.
 * Do not leave HttpOnly stytch_session cookies set; that blocks SDK updateSession.
 */
export async function POST(_request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();

  if (!session?.access_token) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  try {
    const attested = await attestSupabaseAccessToken(session.access_token, session.user.id);

    // Clear any previously set HttpOnly Stytch cookies from an earlier attempt
    // so the browser SDK can own session cookies.
    const cookieStore = await cookies();
    cookieStore.delete("stytch_session");
    cookieStore.delete("stytch_session_jwt");

    return NextResponse.json({
      ok: true,
      stytchUserId: attested.stytchUserId,
      sessionToken: attested.sessionToken,
      sessionJwt: attested.sessionJwt,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Attest failed";
    console.error("[mcp] attest failed", message);
    return NextResponse.json(
      {
        error:
          "Could not bridge your Village login to Connected Apps. Check the Stytch Trusted Auth issuer (no trailing slash on the Supabase issuer URL) and try again.",
      },
      { status: 502 },
    );
  }
}
