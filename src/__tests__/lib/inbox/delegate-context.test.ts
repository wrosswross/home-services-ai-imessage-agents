import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: { findFirst: vi.fn() },
    conversation: { findFirst: vi.fn() },
  },
}));

import { buildInboxDelegateContext } from "@/lib/inbox/delegate-context";
import { prisma } from "@/lib/prisma";

describe("buildInboxDelegateContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("builds referenced customer context and snippet", async () => {
    vi.mocked(prisma.message.findFirst).mockResolvedValueOnce({
      body: "Quote for Sarah Chen at 142 Maple Ave\nReady to send?",
      bodyText: null,
      channel: "sms",
    } as never);
    vi.mocked(prisma.conversation.findFirst).mockResolvedValueOnce({
      id: "conv-customer",
      mode: "homeowner_dm",
      primaryChannel: "email",
      subject: "Re: Gutter quote",
      participants: [
        {
          actorId: "actor-customer",
          actor: {
            kind: "homeowner",
            firstName: "Sarah",
            lastName: "Chen",
            phoneE164: "+14045550199",
            email: "sarah@example.com",
          },
        },
      ],
      messages: [
        {
          channel: "email",
          body: null,
          bodyText: "Thursday afternoon works if that's still open.",
          attachments: [],
        },
      ],
    } as never);

    const context = await buildInboxDelegateContext({
      tenantId: "tenant-1",
      providerThreadId: "provider-thread-1",
      referencedConversationId: "conv-customer",
      customerActorId: "actor-customer",
      quickAction: "running_late",
    });

    expect(context.referencedConversationId).toBe("conv-customer");
    expect(context.customerActorId).toBe("actor-customer");
    expect(context.contactDisplayName).toBe("Sarah Chen");
    expect(context.contactKind).toBe("customer");
    expect(context.channel).toBe("email");
    expect(context.pendingConfirmation).toBe(true);
    expect(context.lastCustomerMessageSnippet).toContain("Thursday afternoon works");
    expect(context.lastCustomerAttachments).toEqual([]);
  });

  it("includes latest customer image attachments for agent analysis", async () => {
    vi.mocked(prisma.message.findFirst).mockResolvedValueOnce({
      body: "I sent photos.",
      bodyText: null,
      channel: "sms",
    } as never);
    vi.mocked(prisma.conversation.findFirst).mockResolvedValueOnce({
      id: "conv-customer",
      mode: "homeowner_dm",
      primaryChannel: "sms",
      subject: null,
      participants: [
        {
          actorId: "actor-customer",
          actor: {
            kind: "homeowner",
            firstName: "Bryce",
            lastName: "Tran",
            phoneE164: "+14045550188",
            email: null,
          },
        },
      ],
      messages: [
        {
          channel: "sms",
          body: "Here are the photos\n[image: https://bucket.blooio.com/api-attachments/photo.jpeg]",
          bodyText: null,
          attachments: [
            {
              id: "attachment-1",
              filename: "photo.jpeg",
              mimeType: "image/jpeg",
              storageUrl: "https://bucket.blooio.com/api-attachments/photo.jpeg",
            },
          ],
        },
      ],
    } as never);

    const context = await buildInboxDelegateContext({
      tenantId: "tenant-1",
      providerThreadId: "provider-thread-1",
      referencedConversationId: "conv-customer",
      customerActorId: "actor-customer",
      quickAction: "draft_quote",
    });

    expect(context.lastCustomerAttachments).toEqual([
      {
        id: "attachment-1",
        filename: "photo.jpeg",
        mimeType: "image/jpeg",
        storageUrl: "https://bucket.blooio.com/api-attachments/photo.jpeg",
        marker: "[image: https://bucket.blooio.com/api-attachments/photo.jpeg]",
      },
    ]);
  });

  it("returns minimal context when no referenced thread is provided", async () => {
    vi.mocked(prisma.message.findFirst).mockResolvedValueOnce({
      body: "Need anything else?",
      bodyText: null,
      channel: "sms",
    } as never);

    const context = await buildInboxDelegateContext({
      tenantId: "tenant-1",
      providerThreadId: "provider-thread-1",
    });

    expect(context.referencedConversationId).toBeNull();
    expect(context.customerActorId).toBeNull();
    expect(context.contactKind).toBeNull();
    expect(context.pendingConfirmation).toBe(false);
    expect(context.source).toBe("inbox_delegate");
  });

  it("enriches crew_dm referenced conversations with crew member name", async () => {
    vi.mocked(prisma.message.findFirst).mockResolvedValueOnce({
      body: "Tell Jake I'm running late.\nSend it?",
      bodyText: null,
      channel: "sms",
    } as never);
    vi.mocked(prisma.conversation.findFirst).mockResolvedValueOnce({
      id: "conv-crew",
      mode: "crew_dm",
      primaryChannel: "sms",
      subject: null,
      participants: [
        {
          actorId: "actor-crew",
          role: "crew",
          actor: {
            kind: "crew",
            firstName: "Jake",
            lastName: "Rivera",
            phoneE164: "+14045550111",
            email: null,
          },
        },
      ],
      messages: [
        {
          channel: "sms",
          body: "On site now.",
          bodyText: null,
          attachments: [],
        },
      ],
    } as never);

    const context = await buildInboxDelegateContext({
      tenantId: "tenant-1",
      providerThreadId: "provider-thread-1",
      referencedConversationId: "conv-crew",
      customerActorId: "actor-crew",
      quickAction: "running_late",
    });

    expect(context.referencedConversationId).toBe("conv-crew");
    expect(context.customerActorId).toBe("actor-crew");
    expect(context.contactDisplayName).toBe("Jake Rivera");
    expect(context.contactKind).toBe("crew");
    expect(context.channel).toBe("sms");
    expect(context.pendingConfirmation).toBe(true);
    expect(context.lastCustomerMessageSnippet).toContain("On site now");
  });

  it("falls back to 'Crew member' when crew participant has no name", async () => {
    vi.mocked(prisma.message.findFirst).mockResolvedValueOnce({
      body: "Got it.",
      bodyText: null,
      channel: "sms",
    } as never);
    vi.mocked(prisma.conversation.findFirst).mockResolvedValueOnce({
      id: "conv-crew",
      mode: "crew_dm",
      primaryChannel: "sms",
      subject: null,
      participants: [],
      messages: [],
    } as never);

    const context = await buildInboxDelegateContext({
      tenantId: "tenant-1",
      providerThreadId: "provider-thread-1",
      referencedConversationId: "conv-crew",
    });

    expect(context.contactDisplayName).toBe("Crew member");
    expect(context.contactKind).toBe("crew");
    expect(context.contactDisplayName).not.toBe("Customer");
  });
});
