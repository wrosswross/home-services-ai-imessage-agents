import { type NextRequest, NextResponse } from "next/server";
import { authorizeCron } from "@/records/lib/cron/auth";
import { produceJobStartsSoon } from "@/records/lib/notifications-producers";

export async function GET(request: NextRequest) {
  const denied = authorizeCron(request);
  if (denied) return denied;

  const { produced } = await produceJobStartsSoon();
  return NextResponse.json({ ok: true, dispatched: produced });
}
