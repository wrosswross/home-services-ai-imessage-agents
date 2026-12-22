// One mute state for a customer group. Older groups carry the
// original `__group_quiet` fact; newer code writes conversations.agent_muted_at
// (which the app shows). Both are read, and both are written, so "village
// quiet" and "Village, come back" mean the same thing on every path.

import { loadCollectedFacts, mergeCollectedFacts } from "@/lib/calendar/calendar-facts";
import { prisma } from "@/lib/prisma";

export const LEGACY_QUIET_KEY = "__group_quiet";

export async function isGroupMuted(conversationId: string): Promise<boolean> {
  const [conversation, facts] = await Promise.all([
    prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { agentMutedAt: true },
    }),
    loadCollectedFacts(conversationId),
  ]);
  return Boolean(conversation?.agentMutedAt) || facts[LEGACY_QUIET_KEY] === true;
}

export async function setGroupMuted(conversationId: string, muted: boolean): Promise<void> {
  await prisma.conversation.update({
    where: { id: conversationId },
    data: { agentMutedAt: muted ? new Date() : null },
  });
  await mergeCollectedFacts(conversationId, { [LEGACY_QUIET_KEY]: muted });
}
