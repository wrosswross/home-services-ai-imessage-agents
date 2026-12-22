import { describe, it, expect, vi, beforeEach } from "vitest";

const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockFindUniqueActor = vi.hoisted(() => vi.fn());
const mockProviderPrefsFindUnique = vi.hoisted(() => vi.fn());
const mockCreateInboxTask = vi.hoisted(() => vi.fn());
const mockReopenInboxTask = vi.hoisted(() => vi.fn());
const mockNotifyProvider = vi.hoisted(() => vi.fn());
const mockRequireCtx = vi.hoisted(() => vi.fn());
const mockMove = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
    actor: { findUnique: mockFindUniqueActor },
    providerPreferences: { findUnique: mockProviderPrefsFindUnique },
    inboxTask: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}));

vi.mock("@/lib/inbox/create-inbox-task", () => ({
  createInboxTask: mockCreateInboxTask,
}));

vi.mock("@/lib/inbox/task-lifecycle", () => ({
  reopenInboxTask: mockReopenInboxTask,
}));

vi.mock("@/lib/delivery/notify-provider", () => ({
  notifyProvider: mockNotifyProvider,
}));

vi.mock("@/lib/locale/translate-message", () => ({
  translateOutboundMessage: vi.fn(async ({ text }: { text: string }) => text),
}));

vi.mock("@/lib/context", () => ({
  requireCtx: mockRequireCtx,
}));

vi.mock("@/lib/delivery/move-direct-chat-to-group", async (orig) => ({
  ...(await orig<typeof import("@/lib/delivery/move-direct-chat-to-group")>()),
  moveDirectChatToGroup: mockMove,
}));

import { requestCallback } from "@/lib/tools/homeowner/request-callback";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireCtx.mockReturnValue({
    tenantId: "11111111-1111-4111-8111-111111111111",
    conversationId: "22222222-2222-4222-8222-222222222222",
    actorId: "33333333-3333-4333-8333-333333333333",
    mode: "homeowner_dm",
    role: "homeowner",
    participants: [],
  });
  mockQueryRaw
    .mockResolvedValueOnce([{ linked_provider_profile_id: "11111111-1111-4111-8111-111111111111" }])
    .mockResolvedValueOnce([{ business_name: "Atlanta Shine" }]);
  mockFindUniqueActor.mockResolvedValue({
    id: "33333333-3333-4333-8333-333333333333",
    firstName: "Walter",
    lastName: null,
    phoneE164: "+14045550101",
    email: null,
  });
  mockProviderPrefsFindUnique.mockResolvedValue(null);
  mockCreateInboxTask.mockResolvedValue({ ok: true, taskId: "task-1", created: true });
  mockReopenInboxTask.mockResolvedValue({ ok: false, reason: "task_not_found" });
  mockNotifyProvider.mockResolvedValue({ ok: false, reason: "no_provider_sms_route" });
  mockMove.mockResolvedValue({ status: "not_direct" });
});

describe("request_callback", () => {
  it("uses linked tenant id when model passes null uuid", async () => {
    const result = await requestCallback.handler!(
      {
        providerProfileId: "00000000-0000-0000-0000-000000000000",
        note: "Deck quote",
      },
      null as never,
    );

    expect(mockReopenInboxTask).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "quote_requested",
        reason: "new_customer_decision",
      }),
    );
    expect(mockCreateInboxTask).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "11111111-1111-4111-8111-111111111111",
        kind: "quote_requested",
        referencedConversationId: "22222222-2222-4222-8222-222222222222",
      }),
    );
    expect(result).toContain("Needs You");
    expect(result).not.toContain("has been notified in Inbox and by text");
  });

  it("fails closed when inbox task cannot be created", async () => {
    mockCreateInboxTask.mockResolvedValueOnce({ ok: false, reason: "referenced_conversation_not_found" });

    const result = await requestCallback.handler!(
      { note: "Deck quote" },
      null as never,
    );

    expect(result).toContain("couldn't add this");
    expect(mockNotifyProvider).not.toHaveBeenCalled();
  });

  it("uses the attributed CRM customer name and clean punctuation in a group", async () => {
    const customerActorId = "44444444-4444-4444-8444-444444444444";
    mockRequireCtx.mockReturnValue({
      tenantId: "11111111-1111-4111-8111-111111111111",
      conversationId: "22222222-2222-4222-8222-222222222222",
      actorId: customerActorId,
      mode: "customer_group",
      role: "homeowner",
      participants: [
        {
          actorId: customerActorId,
          role: "homeowner",
          name: null,
        },
      ],
    });
    mockFindUniqueActor.mockResolvedValueOnce({
      id: customerActorId,
      firstName: null,
      lastName: null,
      phoneE164: "+14041000002",
      email: null,
    });
    mockQueryRaw.mockReset();
    mockQueryRaw
      .mockResolvedValueOnce([
        {
          linked_provider_profile_id:
            "11111111-1111-4111-8111-111111111111",
        },
      ])
      .mockResolvedValueOnce([{ name: "Charles Reyes" }])
      .mockResolvedValueOnce([{ business_name: "Atlanta Shine" }]);
    mockNotifyProvider.mockResolvedValueOnce({ ok: true });

    await requestCallback.handler!(
      {
        note: "Confirm the fence quote visit.",
        taskKind: "callback_requested",
      },
      null as never,
    );

    expect(mockFindUniqueActor).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: customerActorId } }),
    );
    expect(mockCreateInboxTask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Follow up with Charles Reyes",
        subjectActorId: customerActorId,
        metadata: {
          trigger: "request_callback",
          customerName: "Charles Reyes",
        },
      }),
    );
    expect(mockNotifyProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining(
          "Callback requested from Charles Reyes: Confirm the fence quote visit. Check Inbox",
        ),
        pendingFacts: expect.objectContaining({
          customerActorId,
          active_customer_name: "Charles Reyes",
        }),
      }),
    );
    expect(mockNotifyProvider.mock.calls[0]?.[0]?.message).not.toContain("..");
  });

  it("with the provider in the group, the question still goes to their own thread", async () => {
    mockRequireCtx.mockReturnValue({
      tenantId: "11111111-1111-4111-8111-111111111111",
      conversationId: "22222222-2222-4222-8222-222222222222",
      actorId: "33333333-3333-4333-8333-333333333333",
      mode: "customer_group",
      role: "homeowner",
      participants: [
        {
          actorId: "55555555-5555-4555-8555-555555555555",
          role: "provider",
          name: "Avery",
        },
        {
          actorId: "33333333-3333-4333-8333-333333333333",
          role: "homeowner",
          name: "Remy",
        },
      ],
    });

    const result = await requestCallback.handler!(
      { note: "Need Avery to confirm 1pm", taskKind: "callback_requested" },
      null as never,
    );

    expect(result).not.toContain("Ask them here");
    expect(mockCreateInboxTask).toHaveBeenCalled();
  });

  it("still notifies when the group has no provider participant", async () => {
    mockRequireCtx.mockReturnValue({
      tenantId: "11111111-1111-4111-8111-111111111111",
      conversationId: "22222222-2222-4222-8222-222222222222",
      actorId: "33333333-3333-4333-8333-333333333333",
      mode: "customer_group",
      role: "homeowner",
      participants: [
        {
          actorId: "33333333-3333-4333-8333-333333333333",
          role: "homeowner",
          name: "Remy",
        },
      ],
    });
    mockNotifyProvider.mockResolvedValueOnce({ ok: true });

    const result = await requestCallback.handler!(
      { note: "Remy wants Tuesday afternoon.", taskKind: "callback_requested" },
      null as never,
    );

    expect(mockCreateInboxTask).toHaveBeenCalled();
    expect(mockNotifyProvider).toHaveBeenCalled();
    expect(result).toContain("has been notified");
  });

  it("customer asks for a person on a direct thread: owner is relayed AND added to a group", async () => {
    mockNotifyProvider.mockResolvedValue({ ok: true });
    mockMove.mockResolvedValue({
      status: "moved",
      groupConversationId: "group-conv",
      line: "Adding Reed from Atlanta Shine so you two can talk directly.",
      ownerName: "Reed",
    });
    const handler = requestCallback.handler as (i: unknown, o: unknown) => Promise<string>;

    const result = await handler({ note: "Wants to talk to a person", customerAskedForPerson: true }, null);

    expect(mockMove).toHaveBeenCalledWith({
      conversationId: "22222222-2222-4222-8222-222222222222",
      trigger: "customer_asked_for_person",
    });
    expect(mockCreateInboxTask).toHaveBeenCalled();
    expect(mockNotifyProvider).toHaveBeenCalled();
    expect(result).toContain("Atlanta Shine has been notified in Inbox and by text.");
    expect(result).toContain('posted "Adding Reed from Atlanta Shine so you two can talk directly."');
  });

  it("a group that can't be made stays one-on-one with the usual relay", async () => {
    mockNotifyProvider.mockResolvedValue({ ok: true });
    mockMove.mockResolvedValue({ status: "group_unavailable", reason: "group_create_failed", ownerName: "Reed" });
    const handler = requestCallback.handler as (i: unknown, o: unknown) => Promise<string>;

    const result = await handler({ note: "Wants a person", customerAskedForPerson: true }, null);

    expect(mockNotifyProvider).toHaveBeenCalled();
    expect(result).toContain("stays one-on-one");
  });

  it("does not move without the ask-for-a-person flag", async () => {
    const handler = requestCallback.handler as (i: unknown, o: unknown) => Promise<string>;
    await handler({ note: "exact price for the deck" }, null);
    expect(mockMove).not.toHaveBeenCalled();
  });
});
