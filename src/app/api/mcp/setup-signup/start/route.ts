import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { tryNormalizePhoneStrict } from "@/records/lib/auth/phone";
import { checkMcpRateLimit } from "@/records/lib/mcp/rate-limit";
import { getClientIp } from "@/records/lib/rate-limit/client-ip";
import { SetupSignupError, startSetupSignIn } from "@/records/lib/connect/setup-signup";

const bodySchema = z.object({ phone: z.string().min(7).max(20) });

/**
 * Connect window, step 1 (no session yet): says whether this phone signs in or
 * signs up from an AI setup draft, and prepares the login a new pro's code is
 * texted to. The code itself is sent by the browser through Supabase.
 */
export async function POST(request: NextRequest) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  const phone = parsed.success ? tryNormalizePhoneStrict(parsed.data.phone) : null;
  if (!phone) {
    return NextResponse.json({ error: "Enter a valid cell number." }, { status: 400 });
  }

  for (const [key, max] of [
    [`connect-setup-ip:${getClientIp(request)}`, 20],
    [`connect-setup-phone:${phone}`, 6],
  ] as const) {
    const limited = await checkMcpRateLimit(key, max, 10 * 60 * 1000);
    if (!limited.ok) {
      return NextResponse.json(
        { error: `Too many tries. Try again in ${limited.retryAfterSec} seconds.` },
        { status: 429 },
      );
    }
  }

  try {
    return NextResponse.json({ phone, ...(await startSetupSignIn(phone)) });
  } catch (err) {
    const status = err instanceof SetupSignupError ? err.status : 500;
    const message = err instanceof SetupSignupError ? err.message : "Please try again.";
    return NextResponse.json({ error: message }, { status });
  }
}
