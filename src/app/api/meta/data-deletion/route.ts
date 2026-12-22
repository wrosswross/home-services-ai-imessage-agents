import { NextResponse, type NextRequest } from "next/server";

import { handleDataDeletion } from "@/records/lib/meta/data-deletion";
import { parseSignedRequest, readSignedRequestParam } from "@/records/lib/meta/signed-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Meta's Data Deletion Request URL (App Dashboard, Settings, Basic). Meta
 * POSTs a `signed_request` with the person's app-scoped user_id; Village
 * deletes the Facebook data it holds for them (src/lib/meta/data-deletion.ts)
 * and answers with the JSON Meta requires: a status page URL and an
 * alphanumeric confirmation code.
 */
export async function POST(request: NextRequest) {
  const appSecret = process.env.META_APP_SECRET?.trim();
  if (!appSecret) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const payload = parseSignedRequest(await readSignedRequestParam(request), appSecret);
  if (!payload?.userId) {
    return NextResponse.json({ error: "Invalid signed_request" }, { status: 400 });
  }
  try {
    const { confirmationCode, url } = await handleDataDeletion(payload.userId);
    return NextResponse.json({ url, confirmation_code: confirmationCode });
  } catch (err) {
    console.error("[meta-data-deletion] failed", { err: String(err).slice(0, 200) });
    return NextResponse.json({ error: "Try again" }, { status: 500 });
  }
}
