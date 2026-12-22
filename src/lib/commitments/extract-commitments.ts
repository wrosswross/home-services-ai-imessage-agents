// Post-turn commitment extraction: promises made in outbound messages become
// trackable rows, and open promises matched by the same turn get closed.
// One Haiku call handles both directions. Fails closed on invalid output.

import { z } from "zod";

import { callClaude, CLAUDE_HAIKU } from "@/lib/claude";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import type { Ctx } from "@/lib/resolver";

export type CommitmentExtractionInput = {
  tenantId: string;
  conversationId: string;
  customerActorId: string | null;
  sourceMessageId?: string | null;
  madeBy: "village" | "provider";
  outboundText: string;
};

const ExtractionResultSchema = z.object({
  newCommitments: z.array(
    z.object({
      content: z.string().min(5).max(400),
      dueAtIso: z.string().nullable(),
    }),
  ),
  fulfilledIds: z.array(z.string().uuid()),
});

const EXTRACTION_SYSTEM = `You analyze an outbound message that an AI assistant (Village) or a service provider just sent. You track promises (commitments) so future turns never contradict or drop them.

A commitment is a concrete promise that requires future follow-through, e.g.:
- "The team will follow up with you shortly to confirm a time"
- "We'll send a calendar invite once confirmed"
- "I'll get a quote over to you today"

NOT commitments: greetings, questions, completed actions ("I've sent the quote"), general statements, offers requiring the other party to act first ("just say the word").

You are given the outbound message and the list of currently OPEN commitments (each with an id). Return JSON with exactly these fields:
{
  "newCommitments": [{ "content": "<concise third-person promise>", "dueAtIso": "<ISO 8601 datetime or null>" }],
  "fulfilledIds": ["<id of any open commitment this message clearly fulfills>"]
}

Rules:
- Do not re-add a promise that is already in the open list (even with different wording).
- Only include dueAtIso when the message states a concrete deadline; otherwise null.
- A commitment is fulfilled when the message shows the promised thing happened ("here's the calendar invite" fulfills "we'll send a calendar invite").
- Return {"newCommitments": [], "fulfilledIds": []} when there is nothing to track.`;

export async function extractCommitments(
  input: CommitmentExtractionInput,
  ctx: Ctx,
): Promise<{ created: number; fulfilled: number }> {
  // Idempotency: one extraction per source message.
  if (input.sourceMessageId) {
    const existing = await prisma.commitment.findFirst({
      where: { sourceMessageId: input.sourceMessageId },
      select: { id: true },
    });
    if (existing) return { created: 0, fulfilled: 0 };
  }

  const openCommitments = await prisma.commitment.findMany({
    where: {
      tenantId: input.tenantId,
      status: "open",
      ...(input.customerActorId
        ? { customerActorId: input.customerActorId }
        : { conversationId: input.conversationId }),
    },
    orderBy: { createdAt: "desc" },
    take: 12,
    select: { id: true, content: true },
  });

  const openList =
    openCommitments.length > 0
      ? openCommitments.map((c) => `- id: ${c.id} | ${c.content}`).join("\n")
      : "(none)";

  const result = await callClaude({
    model: CLAUDE_HAIKU,
    system: EXTRACTION_SYSTEM,
    messages: [
      {
        role: "user",
        content: `Outbound message (sent by ${input.madeBy}):\n"""${input.outboundText}"""\n\nOpen commitments:\n${openList}`,
      },
    ],
    ctx,
    purpose: "classifier",
    maxTokens: 680,
  });

  let parsed: z.infer<typeof ExtractionResultSchema>;
  try {
    const raw = JSON.parse(result.content ?? "{}");
    parsed = ExtractionResultSchema.parse(raw);
  } catch {
    logger.warn("commitments.extract.parse_failed", {
      conversationId: input.conversationId,
      sourceMessageId: input.sourceMessageId ?? null,
    });
    return { created: 0, fulfilled: 0 };
  }

  const knownIds = new Set(openCommitments.map((c) => c.id));
  const fulfilledIds = parsed.fulfilledIds.filter((id) => knownIds.has(id));

  if (fulfilledIds.length > 0) {
    await prisma.commitment.updateMany({
      where: { id: { in: fulfilledIds }, tenantId: input.tenantId },
      data: { status: "fulfilled", resolvedAt: new Date() },
    });
  }

  let created = 0;
  for (const item of parsed.newCommitments.slice(0, 5)) {
    const dueAt = item.dueAtIso ? new Date(item.dueAtIso) : null;
    await prisma.commitment.create({
      data: {
        tenantId: input.tenantId,
        customerActorId: input.customerActorId,
        conversationId: input.conversationId,
        sourceMessageId: input.sourceMessageId ?? null,
        madeBy: input.madeBy,
        content: item.content,
        dueAt: dueAt && !Number.isNaN(dueAt.getTime()) ? dueAt : null,
      },
    });
    created++;
  }

  if (created > 0 || fulfilledIds.length > 0) {
    logger.info("commitments.extract.complete", {
      conversationId: input.conversationId,
      created,
      fulfilled: fulfilledIds.length,
    });
  }

  return { created, fulfilled: fulfilledIds.length };
}
