import type { NextRequest } from "next/server";

export function getClientIp(request: NextRequest | Request): string {
  const h = request.headers;
  const forwarded = h.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 128);
  }
  const real = h.get("x-real-ip");
  if (real?.trim()) return real.trim().slice(0, 128);
  const cf = h.get("cf-connecting-ip");
  if (cf?.trim()) return cf.trim().slice(0, 128);
  return "unknown";
}
