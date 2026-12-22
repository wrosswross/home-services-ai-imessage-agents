import { callClaude, CLAUDE_MAIN_AGENT } from "@/lib/claude";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import type { Ctx } from "@/lib/resolver";

const CONSOLIDATION_SYSTEM = `You are building a relationship summary for a home services provider's AI assistant. This summary will be injected into the assistant's system prompt every time it interacts with this customer. It must be:

1. CONCISE — under 400 tokens. The assistant reads this on every turn.
2. STRUCTURED — use clear sections: Identity, Preferences, Pricing, Logistics, Relationship Notes, Recent Activity.
3. ACTIONABLE — focus on information that changes how the assistant should behave. "Karen prefers Thursday mornings" is actionable. "Karen texted on May 3" is not.
4. TEMPORALLY AWARE — if a fact was superseded, only include the current version. Mention the change if it is relevant ("discount updated from 10% to 15% on May 20").
5. HONEST about confidence — if something was inferred rather than explicitly stated, note it.
6. CHANNEL-AGNOSTIC — do NOT organize by channel (SMS vs email). The customer is one person. Present facts topically, not by source.

Output the summary as plain text, not JSON. The assistant will read it as part of its system prompt.`;

export type ConsolidationResult = {
  summary: string;
  entryCount: number;
  tokenEstimate: number;
};

export async function consolidateCustomerMemory(
  tenantId: string,
  customerActorId: string,
  ctx: Ctx,
): Promise<ConsolidationResult> {
  const entries = await prisma.customerMemoryEntry.findMany({
    where: {
      tenantId,
      customerActorId,
      validUntil: null,
    },
    orderBy: { createdAt: "asc" },
    select: {
      source: true,
      category: true,
      content: true,
      confidence: true,
      createdAt: true,
    },
  });

  if (entries.length === 0) {
    return { summary: "", entryCount: 0, tokenEstimate: 0 };
  }

  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const events = await prisma.conversationEvent.findMany({
    where: {
      tenantId,
      customerActorId,
      createdAt: { gte: thirtyDaysAgo },
    },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: {
      kind: true,
      summary: true,
      createdAt: true,
    },
  });

  const actor = await prisma.actor.findUnique({
    where: { id: customerActorId },
    select: { firstName: true, lastName: true, phoneE164: true, email: true, zip: true },
  });

  const entryLines = entries.map((e) => {
    const date = e.createdAt.toISOString().slice(0, 10);
    return `[${e.category}] ${e.content} (${date}, confidence: ${e.confidence})`;
  });

  const eventLines = events.map((e) => {
    const date = e.createdAt.toISOString().slice(0, 10);
    return `- ${date}: ${e.summary}`;
  });

  const identity = actor
    ? [
        actor.firstName && `Name: ${actor.firstName}${actor.lastName ? ` ${actor.lastName}` : ""}`,
        actor.phoneE164 && `Phone: ${actor.phoneE164}`,
        actor.email && `Email: ${actor.email}`,
        actor.zip && `Zip: ${actor.zip}`,
      ]
        .filter(Boolean)
        .join("\n")
    : "No identity on file";

  const userMessage = `Customer identity:\n${identity}\n\nMemory entries (${entries.length} total):\n${entryLines.join("\n")}${eventLines.length > 0 ? `\n\nRecent activity:\n${eventLines.join("\n")}` : ""}`;

  const result = await callClaude({
    model: CLAUDE_MAIN_AGENT,
    system: CONSOLIDATION_SYSTEM,
    messages: [{ role: "user", content: userMessage }],
    ctx,
    purpose: "memory_consolidation",
    maxTokens: 600,
  });

  const summary = result.content ?? "";

  // ~4 chars per token is a rough heuristic for English text
  const tokenEstimate = Math.ceil(summary.length / 4);

  if (tokenEstimate > 400) {
    logger.warn("memory.consolidate.summary_too_long", {
      tenantId,
      customerActorId,
      tokenEstimate,
    });
  }

  // Cache in Actor.inferredFacts keyed by tenantId. Avoids a new table while
  // leveraging the existing JSON column for per-tenant memory summaries.
  const existingFacts = ((await prisma.actor.findUnique({
    where: { id: customerActorId },
    select: { inferredFacts: true },
  }))?.inferredFacts as Record<string, unknown>) ?? {};

  const updatedFacts = {
    ...existingFacts,
    [`memorySummary:${tenantId}`]: {
      summary,
      entryCount: entries.length,
      tokenEstimate,
      consolidatedAt: new Date().toISOString(),
    },
  };

  await prisma.actor.update({
    where: { id: customerActorId },
    data: {
      inferredFacts: updatedFacts as object,
    },
  });

  return { summary, entryCount: entries.length, tokenEstimate };
}

/**
 * Load a cached customer memory summary. Returns null if no summary exists.
 */
export async function loadMemorySummary(
  tenantId: string,
  customerActorId: string,
): Promise<string | null> {
  const actor = await prisma.actor.findUnique({
    where: { id: customerActorId },
    select: { inferredFacts: true },
  });

  const facts = actor?.inferredFacts as Record<string, unknown> | null;
  const cached = facts?.[`memorySummary:${tenantId}`] as { summary: string } | undefined;
  return cached?.summary ?? null;
}
