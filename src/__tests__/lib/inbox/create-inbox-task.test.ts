import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindFirstConversation = vi.hoisted(() => vi.fn());
const mockFindFirstTask = vi.hoisted(() => vi.fn());
const mockFindManyTasks = vi.hoisted(() => vi.fn());
const mockUpdateTask = vi.hoisted(() => vi.fn());
const mockCreateTask = vi.hoisted(() => vi.fn());
const mockCreateEvent = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: { findFirst: mockFindFirstConversation },
    inboxTask: {
      findFirst: mockFindFirstTask,
      findMany: mockFindManyTasks,
      update: mockUpdateTask,
      create: mockCreateTask,
    },
    conversationEvent: { create: mockCreateEvent },
  },
}));

import { createInboxTask, resolveInboxTask } from "@/lib/inbox/create-inbox-task";

const TENANT = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  vi.clearAllMocks();
  mockFindFirstConversation.mockResolvedValue({ id: CONV, mode: "homeowner_dm" });
  mockFindManyTasks.mockResolvedValue([]);
  mockCreateEvent.mockResolvedValue({ id: "evt-1" });
  mockCreateTask.mockResolvedValue({ id: "task-1" });
});

describe("createInboxTask", () => {
  it("accepts a shared-number thread linked to this provider", async () => {
    await createInboxTask({
      tenantId: TENANT,
      kind: "schedule_conflict",
      title: "Kim Vo asked for Thursdays",
      preview: "Kim's street is on your Tuesday loop.",
      referencedConversationId: CONV,
    });
    expect(mockFindFirstConversation.mock.calls[0]![0].where).toEqual({
      id: CONV,
      active: true,
      OR: [{ tenantId: TENANT }, { linkedProviderProfileId: TENANT }],
    });
  });

  it("creates a new open task and conversation event", async () => {
    const result = await createInboxTask({
      tenantId: TENANT,
      kind: "quote_requested",
      title: "Send Walter a quote",
      preview: "Deck pressure washing",
      referencedConversationId: CONV,
      subjectActorId: "33333333-3333-4333-8333-333333333333",
    });

    expect(result).toEqual({ ok: true, taskId: "task-1", created: true });
    expect(mockCreateEvent).toHaveBeenCalledOnce();
    expect(mockCreateTask).toHaveBeenCalledOnce();
  });

  it("bumps an existing processing task instead of duplicating", async () => {
    mockFindManyTasks.mockResolvedValueOnce([
      {
        id: "task-processing",
        kind: "quote_requested",
        status: "processing",
        subjectActorId: null,
        metadata: {},
        createdAt: new Date(),
      },
    ]);

    const result = await createInboxTask({
      tenantId: TENANT,
      kind: "quote_requested",
      title: "Send Walter a quote",
      preview: "Still drafting",
      referencedConversationId: CONV,
    });

    expect(result).toEqual({ ok: true, taskId: "task-processing", created: false });
    expect(mockFindManyTasks).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["open", "processing"] },
        }),
      }),
    );
  });

  it("bumps an existing open task instead of duplicating", async () => {
    mockFindManyTasks.mockResolvedValueOnce([
      {
        id: "task-existing",
        kind: "quote_requested",
        status: "open",
        subjectActorId: null,
        metadata: {},
        createdAt: new Date(),
      },
    ]);

    const result = await createInboxTask({
      tenantId: TENANT,
      kind: "quote_requested",
      title: "Send Walter a quote",
      preview: "Updated preview",
      referencedConversationId: CONV,
    });

    expect(result).toEqual({ ok: true, taskId: "task-existing", created: false });
    expect(mockUpdateTask).toHaveBeenCalledOnce();
    expect(mockCreateTask).not.toHaveBeenCalled();
  });

  it("keeps a test lead's flag when another writer refreshes the task", async () => {
    mockFindManyTasks.mockResolvedValueOnce([
      {
        id: "task-existing",
        kind: "callback_requested",
        status: "open",
        subjectActorId: null,
        metadata: { trigger: "storefront_lead", isTest: true },
        createdAt: new Date(),
      },
    ]);

    await createInboxTask({
      tenantId: TENANT,
      kind: "callback_requested",
      title: "Check availability for Walter",
      preview: "Is Tuesday open?",
      referencedConversationId: CONV,
      metadata: { trigger: "availability_inquiry" },
    });

    expect(mockUpdateTask.mock.calls[0]![0].data.metadata).toEqual({
      trigger: "availability_inquiry",
      isTest: true,
    });
  });

  it("lets a writer that knows clear the test flag", async () => {
    mockFindManyTasks.mockResolvedValueOnce([
      {
        id: "task-existing",
        kind: "callback_requested",
        status: "open",
        subjectActorId: null,
        metadata: { isTest: true },
        createdAt: new Date(),
      },
    ]);

    await createInboxTask({
      tenantId: TENANT,
      kind: "callback_requested",
      title: "New message from Vale Patel",
      preview: "Car detailing",
      referencedConversationId: CONV,
      metadata: { trigger: "storefront_lead", isTest: false },
    });

    expect(mockUpdateTask.mock.calls[0]![0].data.metadata).toEqual({
      trigger: "storefront_lead",
      isTest: false,
    });
  });

  it("lets a business's task point at its linked house-tenant 1:1 thread", async () => {
    await createInboxTask({
      tenantId: TENANT,
      kind: "callback_requested",
      title: "Said no: Lena Marsh",
      preview: "Said the new price is too high.",
      referencedConversationId: CONV,
    });
    expect(mockFindFirstConversation.mock.calls[0]![0].where).toEqual({
      id: CONV,
      active: true,
      OR: [{ tenantId: TENANT }, { linkedProviderProfileId: TENANT }],
    });
  });

  it("returns error when referenced conversation missing", async () => {
    mockFindFirstConversation.mockResolvedValueOnce(null);

    const result = await createInboxTask({
      tenantId: TENANT,
      kind: "quote_requested",
      title: "Send Walter a quote",
      preview: "Deck",
      referencedConversationId: CONV,
    });

    expect(result).toEqual({ ok: false, reason: "referenced_conversation_not_found" });
  });
});

describe("resolveInboxTask", () => {
  it("marks task resolved", async () => {
    mockFindFirstTask.mockResolvedValueOnce({ id: "task-1" });

    const result = await resolveInboxTask({
      tenantId: TENANT,
      taskId: "task-1",
      action: "resolve",
    });

    expect(result).toEqual({ ok: true });
    expect(mockUpdateTask).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "task-1" },
        data: expect.objectContaining({ status: "resolved" }),
      }),
    );
  });
});
