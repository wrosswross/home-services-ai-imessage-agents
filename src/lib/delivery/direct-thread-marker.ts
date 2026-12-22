// The marker a direct first reply leaves on its 1:1 thread
// (conversation_contexts.collected_facts). Pure so prompts can read it
// without pulling in the database client.

/** collectedFacts key on the direct thread. Hidden from the homeowner prompt's fact dump. */
export const FIRST_REPLY_DIRECT_FACT = "first_reply_direct";

export type DirectThreadMarker = {
  /** The provider the direct text spoke for. */
  tenantId: string;
  leadId: string | null;
  customerActorId: string;
  customerPhoneE164: string;
  startedAt: string;
  movedToGroupAt?: string;
  groupConversationId?: string | null;
  movedBy?: string;
};

/** Read the marker from collectedFacts; null when absent or malformed. */
export function parseDirectThreadMarker(raw: unknown): DirectThreadMarker | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  if (
    typeof m.tenantId !== "string" ||
    typeof m.customerActorId !== "string" ||
    typeof m.customerPhoneE164 !== "string" ||
    typeof m.startedAt !== "string"
  ) {
    return null;
  }
  return {
    tenantId: m.tenantId,
    leadId: typeof m.leadId === "string" ? m.leadId : null,
    customerActorId: m.customerActorId,
    customerPhoneE164: m.customerPhoneE164,
    startedAt: m.startedAt,
    ...(typeof m.movedToGroupAt === "string" ? { movedToGroupAt: m.movedToGroupAt } : {}),
    ...(typeof m.groupConversationId === "string"
      ? { groupConversationId: m.groupConversationId }
      : {}),
    ...(typeof m.movedBy === "string" ? { movedBy: m.movedBy } : {}),
  };
}
