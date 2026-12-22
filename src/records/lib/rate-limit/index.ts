import { NextResponse, type NextRequest } from "next/server";
import { apiError } from "@/records/lib/api/errors";
import { checkFixedWindowRateLimit } from "./memory";
import { getClientIp } from "./client-ip";

export function applyRateLimit(
  request: NextRequest | Request,
  prefix: string,
  max: number,
  windowMs: number,
): NextResponse | null {
  const result = checkFixedWindowRateLimit(`${prefix}:${getClientIp(request)}`, max, windowMs);
  if (result.ok) return null;

  return apiError(
    "Too many requests. Please try again later.",
    "ApiErrors.rateLimit.tooManyRequests",
    { status: 429, headers: { "Retry-After": String(result.retryAfterSec) } },
  );
}
