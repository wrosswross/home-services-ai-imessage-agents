import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: { findFirst: vi.fn(), create: vi.fn() },
    messageAttachment: { create: vi.fn() },
    transportLedger: { create: vi.fn() },
    conversation: { update: vi.fn() },
    conversationContext: { findUnique: vi.fn() },
    providerPreferences: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/resolver", () => ({
  resolveContext: vi.fn(),
}));

vi.mock("@/lib/channels/agentmail/client", () => ({
  agentmailGetFullMessage: vi.fn(),
}));

vi.mock("@/lib/channels/agentmail/adapter", () => ({
  agentmailAdapter: { reply: vi.fn() },
}));

vi.mock("@/lib/channels/agentmail/format-html", () => ({
  formatReplyHtml: vi.fn(() => "<p>ok</p>"),
  formatReplyText: vi.fn((text: string) => text),
  buildSignatureBlock: vi.fn(() => ""),
  buildSignatureText: vi.fn(() => ""),
}));

vi.mock("@/lib/provider/provider-data", () => ({
  getProviderPublicContact: vi.fn().mockResolvedValue({ businessName: "Pro Wash" }),
}));

vi.mock("@/lib/identity/tenant-provider-actor", () => ({
  findTenantProviderActor: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/locale/preferred-language", () => ({
  refreshDetectedConversationLanguage: vi.fn(),
  loadCustomerPreferredLanguage: vi.fn().mockResolvedValue("en"),
  loadProviderPreferredLanguage: vi.fn().mockResolvedValue("en"),
}));

vi.mock("@/lib/agents/finalize-turn", () => ({
  finalizeTurn: vi.fn(),
}));

vi.mock("@/lib/claude", () => ({
  callClaude: vi.fn(),
  CLAUDE_MAIN_AGENT: "claude",
}));

vi.mock("@/lib/messaging/gate-customer-send", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/messaging/gate-customer-send")>();
  return {
    ...actual,
    inboundReplyMaySend: vi.fn().mockResolvedValue(true),
  };
});

vi.mock("@/agents/homeowner/run", () => ({ runHomeownerAgent: vi.fn() }));
vi.mock("@/agents/provider/run", () => ({ runProviderAgent: vi.fn() }));
vi.mock("@/agents/support/run", () => ({ runSupportAgent: vi.fn() }));
vi.mock("@/agents/waitlist/run", () => ({ runWaitlistAgent: vi.fn() }));
vi.mock("@/agents/parent/run", () => ({ runParentAgent: vi.fn() }));
vi.mock("@/agents/team-group/run", () => ({ runTeamGroupAgent: vi.fn() }));
vi.mock("@/agents/customer-group/run", () => ({
  runCustomerGroupAgent: vi.fn(),
}));

vi.mock("@/lib/calendar/handle-reschedule-consent", () => ({
  handleCustomerRescheduleConsent: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/context", () => ({
  ctxStore: { run: (_ctx: unknown, fn: () => unknown) => fn() },
}));

vi.mock("@/lib/inngest", () => ({
  inngest: {
    createFunction: vi.fn(
      (
        _opts: { id: string },
        _trigger: unknown,
        handler: (args: unknown) => unknown,
      ) => Object.assign((args: unknown) => handler(args), { fn: handler }),
    ),
    send: vi.fn(),
  },
}));

import { prisma } from "@/lib/prisma";
import { resolveContext } from "@/lib/resolver";
import { agentmailGetFullMessage } from "@/lib/channels/agentmail/client";
import { agentmailAdapter } from "@/lib/channels/agentmail/adapter";
import { handleCustomerRescheduleConsent } from "@/lib/calendar/handle-reschedule-consent";
import { runCustomerGroupAgent } from "@/agents/customer-group/run";
import { processInboundEmail } from "@/inngest/functions/process-inbound-email";

const EVENT = {
  data: {
    inboxId: "inbox-1",
    agentmailMessageId: "msg_agentmail_abc",
    agentmailThreadId: "thread-1",
    from: "karen@example.com",
    fromDisplayName: "Karen",
    to: ["pro@example.com"],
    cc: [],
    subject: "Re: Saturday",
    bodyText: "yes",
    bodyHtml: "<p>yes</p>",
    inReplyTo: null,
    references: [],
    attachments: [],
    receivedAt: new Date().toISOString(),
  },
};

const CTX = Object.freeze({
  conversationId: "conv-1",
  mode: "customer_group" as const,
  channel: "email" as const,
  tenantId: "tenant-1",
  actorId: "actor-1",
  role: "homeowner" as const,
  participants: Object.freeze([]),
  scopedToProviderProfileId: null,
});

function makeStep() {
  return {
    run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
  };
}

describe("processInboundEmail reschedule consent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.message.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.message.create).mockResolvedValue({ id: "in-1" } as never);
    vi.mocked(prisma.transportLedger.create).mockResolvedValue({} as never);
    vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);
    vi.mocked(prisma.conversationContext.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.providerPreferences.findUnique).mockResolvedValue(null);
    vi.mocked(resolveContext).mockResolvedValue(CTX);
    vi.mocked(agentmailGetFullMessage).mockResolvedValue({ extractedText: "yes" } as never);
    vi.mocked(agentmailAdapter.reply).mockResolvedValue({
      messageId: "out-1",
      status: "sent",
    } as never);
    vi.mocked(handleCustomerRescheduleConsent).mockResolvedValue({
      handled: true,
      decision: "accepted",
      text: "Thanks, you are all set for the new time.",
      toolCalls: [],
    } as never);
  });

  it("passes the AgentMail message id as the consent transport key", async () => {
    const handler = (processInboundEmail as unknown as { fn: (args: unknown) => Promise<unknown> })
      .fn;

    await handler({ event: EVENT, step: makeStep() });

    expect(vi.mocked(handleCustomerRescheduleConsent)).toHaveBeenCalledWith(
      CTX,
      "yes",
      "msg_agentmail_abc",
    );
    expect(vi.mocked(runCustomerGroupAgent)).not.toHaveBeenCalled();
  });
});
