// In-memory dev sink for outbound email.
// Used when AGENTMAIL_API_KEY is absent so development works offline.
// The sink accumulates replies; call drain() to read and clear them.

import type { AgentMailReplyInput, AgentMailReplyResult } from "./client";

type SunkEmail = {
  inboxId: string;
  messageId: string;
  bodyText: string;
  sentAt: Date;
};

const sink: SunkEmail[] = [];

export const devAgentMailSink = {
  reply: async (input: AgentMailReplyInput): Promise<AgentMailReplyResult> => {
    sink.push({
      inboxId: input.inboxId,
      messageId: input.messageId,
      bodyText: input.bodyText,
      sentAt: new Date(),
    });
    return {
      messageId: "dev-" + Math.random().toString(36).slice(2),
      threadId: "dev-thread-" + Math.random().toString(36).slice(2),
      status: "sent",
    };
  },

  drain: (): SunkEmail[] => sink.splice(0, sink.length),
};
