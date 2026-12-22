import { prisma } from "@/records/lib/prisma";
import type { McpContext } from "@/records/lib/mcp/auth";

export type McpToolOutcome = "ok" | "error" | "rate_limited";

/** One audit row per tool call. Never fails the call it is recording. */
export async function recordMcpToolCall(
  ctx: McpContext,
  toolName: string,
  outcome: McpToolOutcome,
  startedAt: number,
): Promise<void> {
  try {
    await prisma.mcpToolCall.create({
      data: {
        providerProfileId: ctx.providerProfileId,
        grantId: ctx.grantId,
        clientId: ctx.clientId,
        toolName,
        outcome,
        durationMs: Math.max(0, Date.now() - startedAt),
        entityType: ctx.audit?.entityType ?? null,
        entityId: ctx.audit?.entityId ?? null,
      },
    });
  } catch (err) {
    console.error("[mcp] audit write failed", err instanceof Error ? err.message : err);
  }
}
