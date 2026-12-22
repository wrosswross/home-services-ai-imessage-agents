import { prisma } from "@/records/lib/prisma";

export type RateLimitResult = { ok: true } | { ok: false; retryAfterSec: number };

/**
 * Postgres fixed-window rate limit for MCP tool calls.
 * Survives serverless instance churn (unlike the in-memory helper).
 */
export async function checkMcpRateLimit(
  key: string,
  max: number,
  windowMs: number,
): Promise<RateLimitResult> {
  const now = new Date();
  const existing = await prisma.mcpRateLimitBucket.findUnique({
    where: { key },
  });

  if (!existing || now.getTime() - existing.windowStart.getTime() >= windowMs) {
    await prisma.mcpRateLimitBucket.upsert({
      where: { key },
      create: { key, windowStart: now, count: 1 },
      update: { windowStart: now, count: 1 },
    });
    return { ok: true };
  }

  if (existing.count >= max) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((existing.windowStart.getTime() + windowMs - now.getTime()) / 1000),
    );
    return { ok: false, retryAfterSec };
  }

  await prisma.mcpRateLimitBucket.update({
    where: { key },
    data: { count: { increment: 1 } },
  });
  return { ok: true };
}

export const MCP_TOOL_RATE_LIMIT = {
  max: 60,
  windowMs: 60_000,
} as const;
