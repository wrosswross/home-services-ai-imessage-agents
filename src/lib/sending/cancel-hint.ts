// "Say cancel to stop it" is told once per thread per week. Owners learn it fast; saying it on
// every send is noise. Cancel works the same either way.

import { loadCollectedFacts, mergeCollectedFacts } from "@/lib/calendar/calendar-facts";

export const CANCEL_HINT_KEY = "send_cancel_hint_at";
export const CANCEL_HINT_QUIET_MS = 7 * 24 * 60 * 60 * 1000;

/** True when this reply should mention cancel; records that it did. */
export async function cancelHintDue(conversationId: string | null, now: Date = new Date()): Promise<boolean> {
  if (!conversationId) return true;
  try {
    const facts = await loadCollectedFacts(conversationId);
    const last = typeof facts[CANCEL_HINT_KEY] === "string" ? Date.parse(facts[CANCEL_HINT_KEY] as string) : NaN;
    if (Number.isFinite(last) && now.getTime() - last < CANCEL_HINT_QUIET_MS) return false;
    await mergeCollectedFacts(conversationId, { [CANCEL_HINT_KEY]: now.toISOString() });
    return true;
  } catch {
    // Fail toward saying it.
    return true;
  }
}
