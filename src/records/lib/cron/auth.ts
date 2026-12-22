import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/records/lib/api/errors";

export function authorizeCron(request: NextRequest): NextResponse | null {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return apiError("Unauthorized", "ApiErrors.auth.unauthorized", { status: 401 });
  }
  return null;
}
