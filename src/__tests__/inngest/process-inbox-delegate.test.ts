import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: { findFirst: vi.fn(), update: vi.fn() },
    actor: { findUnique: vi.fn() },
    channelEndpoint: { findFirst: vi.fn() },
    message: { create: vi.fn() },
    conversationEvent: { create: vi.fn() },
    inboxTask: { findFirst: vi.fn() },
    inboxTaskEvent: { create: vi.fn() },
    transportLedger: { create: vi.fn() },
  },
}));

vi.mock("@/lib/delivery/sms-sender", () => ({
  getSmsSenderAddress: vi.fn(),
}));

vi.mock("@/lib/channels/blooio/adapter", () => ({
  blooioAdapter: {
    send: vi.fn().mockResolvedValue({ status: "accepted", messageSid: "sms-1" }),
  },
}));

vi.mock("@/lib/channels/blooio/client", () => ({
  startTypingPulse: vi.fn(() => () => {}),
  blooioStopTyping: vi.fn().mockResolvedValue(undefined),
  blooioChatIdFromStoredSid: vi.fn(
    (sid: string | null, phone?: string | null) =>
      sid?.startsWith("group:") ? sid.slice("group:".length) : phone ?? null,
  ),
}));

vi.mock("@/lib/delivery/is-eval-mode", () => ({
  isEvalMode: vi.fn().mockReturnValue(false),
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/resolver", () => ({
  resolveContext: vi.fn(),
}));

vi.mock("@/agents/provider/run", () => ({
  runProviderAgent: vi.fn(),
}));

vi.mock("@/lib/inngest", () => ({
  inngest: {
    send: vi.fn(),
    createFunction: vi.fn(
      (
        opts: { id: string },
        trigger: unknown,
        handler: (args: unknown) => unknown,
      ) => {
        const fn = Object.assign(
          (args: unknown) => handler(args),
          { opts, trigger, fn: handler },
        );
        return fn;
      },
    ),
  },
}));

import { runProviderAgent } from "@/agents/provider/run";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { prisma } from "@/lib/prisma";
import { resolveContext } from "@/lib/resolver";
import { startTypingPulse } from "@/lib/channels/blooio/client";
import { processInboxDelegate } from "@/inngest/functions/process-inbox-delegate";

const BASE_EVENT = {
  data: {
    delegateId: "11111111-1111-4111-8111-111111111111",
    tenantId: "tenant-1",
    providerActorId: "provider-actor-1",
    providerThreadId: "provider-thread-1",
    referencedConversationId: "customer-thread-1",
    customerActorId: "customer-actor-1",
    quickAction: "running_late",
    composedBody: "[Inbox · Re: Sarah Chen · sms]\nTell Sarah Chen I'm running late.",
    inboxContext: {
      source: "inbox_delegate",
      referencedConversationId: "customer-thread-1",
      customerActorId: "customer-actor-1",
      contactDisplayName: "Sarah Chen",
      contactKind: "customer",
      channel: "sms",
      emailSubject: null,
      lastCustomerMessageSnippet: "See you at 3",
      lastCustomerAttachments: [],
      pendingConfirmation: false,
      quickAction: "running_late",
    },
  },
};

function makeStep() {
  return {
    run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
  };
}

function getHandler() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (processInboxDelegate as any).fn as (args: {
    event: typeof BASE_EVENT;
    step: ReturnType<typeof makeStep>;
  }) => Promise<unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  // Prisma findFirst returns a thenable client, so use mockResolvedValueOnce
  // (not async mockImplementation) for the provider then customer lookups.
  vi.mocked(prisma.conversation.findFirst)
    .mockResolvedValueOnce({
      id: "provider-thread-1",
      blooioSid: "group:provider-thread",
      primaryChannel: "sms",
    } as never)
    .mockResolvedValueOnce({
      blooioSid: "group:grp_cust",
      participants: [
        { phoneE164: "+14045550999", actor: { phoneE164: "+14045550999" } },
      ],
    } as never);
  vi.mocked(prisma.actor.findUnique).mockResolvedValue({ phoneE164: "+14045550101" } as never);
  vi.mocked(prisma.message.create).mockResolvedValue({ id: "msg-1" } as never);
  vi.mocked(getSmsSenderAddress).mockResolvedValue("+14045550102");
  vi.mocked(resolveContext).mockResolvedValue({
    conversationId: "provider-thread-1",
    mode: "provider_dm",
    channel: "sms",
    tenantId: "tenant-1",
    actorId: "provider-actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  } as never);
  vi.mocked(runProviderAgent).mockResolvedValue({
    text: "I let them know you are running late.",
    toolCalls: [{ id: "t1", name: "relay_to_customer", input: {}, result: "sent" }],
  } as never);
});

describe("processInboxDelegate", () => {
  it("persists inbound, runs provider agent with context, persists outbound", async () => {
    const handler = getHandler();
    const result = await handler({ event: BASE_EVENT, step: makeStep() });

    expect(result).toEqual({
      ok: true,
      delegateId: BASE_EVENT.data.delegateId,
    });
    expect(vi.mocked(prisma.message.create)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(runProviderAgent)).toHaveBeenCalledWith(
      expect.anything(),
      BASE_EVENT.data.composedBody,
      { inboxContext: BASE_EVENT.data.inboxContext },
    );
    expect(vi.mocked(prisma.conversationEvent.create)).toHaveBeenCalledOnce();
    expect(vi.mocked(startTypingPulse)).toHaveBeenCalledWith({
      fromPhoneE164: "+14045550102",
      chatId: "grp_cust",
    });
  });
});
