// Runtime-swappable AgentMail adapter.
// When AGENTMAIL_API_KEY is absent in non-production, outbound goes to the
// in-memory dev sink so development works without an AgentMail account.

import { env } from "@/lib/env";
import { agentmailReplyToMessage } from "./client";
import { devAgentMailSink } from "./dev-sink";

export const agentmailAdapter =
  env.NODE_ENV !== "production" && !env.AGENTMAIL_API_KEY
    ? devAgentMailSink
    : { reply: agentmailReplyToMessage, drain: () => [] };
