import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/records/lib/supabase/server";
import { finishSetupSignIn, SetupSignupError } from "@/records/lib/connect/setup-signup";
import {
  readSignupAttribution,
  recordProviderSignup,
} from "@/records/lib/attribution/record-provider-signup";
import { metaContextFromRequest } from "@/records/lib/meta/request-context";

const bodySchema = z.object({ termsAccepted: z.boolean().optional().default(false) });

/**
 * Connect window, step 2 (the texted code just verified): creates a new pro's
 * Village account from their AI setup draft. Existing accounts pass through.
 */
export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.phone || !user.phone_confirmed_at) {
    return NextResponse.json({ error: "Verify your cell number first." }, { status: 401 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
  const termsAccepted = parsed.success ? parsed.data.termsAccepted : false;

  try {
    const result = await finishSetupSignIn({
      userId: user.id,
      phoneE164: `+${user.phone.replace(/\D/g, "")}`,
      termsAccepted,
    });
    if (result.created) {
      const attribution = readSignupAttribution(request.cookies);
      await recordProviderSignup({
        userId: user.id,
        channel: "claude",
        attribution,
        meta: metaContextFromRequest(request, attribution),
      });
    }
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof SetupSignupError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[connect] finish setup sign-in failed", err);
    return NextResponse.json(
      { error: "Could not finish creating your account. Please try again." },
      { status: 500 },
    );
  }
}
