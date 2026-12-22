// Markers tool results share with the reply step. Kept dependency-free so the
// sending rules never import a module that can reach a channel.

/** In a draft tool's result when its send was queued in the same call. */
export const SEND_QUEUED_MARKER = "Send status: queued";
