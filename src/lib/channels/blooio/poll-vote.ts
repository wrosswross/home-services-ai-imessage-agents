/**
 * Normalize a Blooio poll.voted payload (flat v2 or { type, data } envelope)
 * into an inbound SMS-shaped vote we can run through first-session parse.
 */

export type BlooioPollVote = {
  pollId: string | null;
  from: string;
  body: string;
  messageSid: string;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;
}

function firstVotedOption(data: Record<string, unknown>): string {
  const voted = data.voted_options;
  if (Array.isArray(voted)) {
    const first = voted.find((item) => typeof item === "string" && item.trim());
    if (typeof first === "string") return first.trim();
  }
  if (typeof data.option === "string" && data.option.trim()) {
    return data.option.trim();
  }
  return "";
}

export function parseBlooioPollVote(payload: unknown): BlooioPollVote | null {
  const root = asRecord(payload);
  if (!root) return null;
  const data =
    root.data && typeof root.data === "object"
      ? (root.data as Record<string, unknown>)
      : root;

  const body = firstVotedOption(data);
  const from =
    (typeof data.sender === "string" && data.sender) ||
    (typeof data.external_id === "string" && data.external_id) ||
    "";
  if (!body || !from) return null;

  const pollId = typeof data.poll_id === "string" ? data.poll_id : null;
  // Never reuse the poll's own id (or the poll message id): we store that on
  // the outbound poll Message, so inbound dedupe would drop the vote.
  const pollRef =
    pollId || (typeof data.message_id === "string" && data.message_id) || "unknown";
  const messageSid = `poll-vote:${pollRef}:${from}:${body}`;

  return { pollId, from, body, messageSid };
}
