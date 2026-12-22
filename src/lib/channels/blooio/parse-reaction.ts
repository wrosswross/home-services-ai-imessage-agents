export type ParsedBlooioReaction = {
  messageId: string;
  sender: string;
  /** Raw value from Blooio, for example "+like" or "+👍". */
  reaction: string;
  action: "add" | "remove";
  partIndex: number | null;
  attachmentIndex: number | null;
  direction: string | null;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function unwrapReactionBody(payload: unknown): Record<string, unknown> | null {
  const root = asRecord(payload);
  if (!root) return null;
  const nested = asRecord(root.data);
  if (nested && (typeof nested.message_id === "string" || typeof nested.reaction === "string")) {
    return nested;
  }
  return root;
}

function readIndex(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  return value;
}

/**
 * Parse a Blooio `message.reaction` body.
 * Documented fields: message_id, reaction, action, part_index, reacted_attachment, sender, direction.
 * Returns null when the body cannot identify a message and a reactor.
 */
export function parseBlooioReaction(payload: unknown): ParsedBlooioReaction | null {
  const body = unwrapReactionBody(payload);
  if (!body) return null;

  const messageId = typeof body.message_id === "string" ? body.message_id.trim() : "";
  const sender =
    (typeof body.sender === "string" && body.sender.trim()) ||
    (typeof asRecord(body.contact)?.identifier === "string"
      ? (asRecord(body.contact)?.identifier as string).trim()
      : "");
  const reaction = typeof body.reaction === "string" ? body.reaction.trim() : "";
  if (!messageId || !sender || !reaction) return null;

  const action = body.action === "remove" ? "remove" : "add";
  const attachment = asRecord(body.reacted_attachment);
  const direction = typeof body.direction === "string" ? body.direction : null;

  return {
    messageId,
    sender,
    reaction,
    action,
    partIndex: readIndex(body.part_index),
    attachmentIndex: attachment ? readIndex(attachment.index) : null,
    direction,
  };
}
