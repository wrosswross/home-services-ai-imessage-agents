import { describe, it, expect, vi, beforeEach } from "vitest";

const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockFindUniqueActor = vi.hoisted(() => vi.fn());
const mockUpdateActor = vi.hoisted(() => vi.fn());
const mockCreateInboxTask = vi.hoisted(() => vi.fn());
const mockNotifyProvider = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
    actor: { findUnique: mockFindUniqueActor, update: mockUpdateActor },
  },
}));

vi.mock("@/lib/inbox/create-inbox-task", () => ({
  createInboxTask: mockCreateInboxTask,
}));

vi.mock("@/lib/delivery/notify-provider", () => ({
  notifyProvider: mockNotifyProvider,
}));

vi.mock("@/lib/tools/homeowner/provider-link", () => ({
  loadLinkedProviderProfileId: vi.fn(async () => "11111111-1111-4111-8111-111111111111"),
  resolveProviderProfileId: (
    _input: string | undefined,
    _tenantId: string,
    linked: string | null,
  ) => linked ?? _tenantId,
}));

vi.mock("@/lib/context", () => ({
  requireCtx: () => ({
    tenantId: "11111111-1111-4111-8111-111111111111",
    conversationId: "22222222-2222-4222-8222-222222222222",
    actorId: "33333333-3333-4333-8333-333333333333",
  }),
}));

import { offerProviderEmailIntro } from "@/lib/tools/homeowner/offer-provider-email-intro";

type Handler = (input: unknown, opts: unknown) => Promise<string>;

beforeEach(() => {
  vi.clearAllMocks();
  mockQueryRaw.mockResolvedValue([{ business_name: "Shine Co" }]);
  mockFindUniqueActor.mockResolvedValue({ firstName: "Jane", lastName: "Doe", email: null });
  mockUpdateActor.mockResolvedValue({});
  mockCreateInboxTask.mockResolvedValue({ ok: true, taskId: "task-1", created: true });
  mockNotifyProvider.mockResolvedValue({ ok: true });
});

describe("offer_provider_email_intro", () => {
  it("notifies the provider with the customer's email and confirms", async () => {
    const result = await (offerProviderEmailIntro.handler as Handler)(
      { customerEmail: "jane@example.com", contextNote: "deck quote" },
      null,
    );

    expect(mockCreateInboxTask).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "11111111-1111-4111-8111-111111111111",
        kind: "callback_requested",
        metadata: expect.objectContaining({ customerEmail: "jane@example.com" }),
      }),
    );
    expect(mockNotifyProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("jane@example.com"),
      }),
    );
    expect(result).toContain("jane@example.com");
    expect(result).toContain("Shine Co");
  });

  it("stores the email on the actor when none is set", async () => {
    await (offerProviderEmailIntro.handler as Handler)(
      { customerEmail: "jane@example.com" },
      null,
    );
    expect(mockUpdateActor).toHaveBeenCalledWith(
      expect.objectContaining({ data: { email: "jane@example.com" } }),
    );
  });

  it("does not overwrite an existing actor email", async () => {
    mockFindUniqueActor.mockResolvedValueOnce({
      firstName: "Jane",
      lastName: "Doe",
      email: "existing@example.com",
    });
    await (offerProviderEmailIntro.handler as Handler)(
      { customerEmail: "jane@example.com" },
      null,
    );
    expect(mockUpdateActor).not.toHaveBeenCalled();
  });

  it("falls back to an inbox-only message when the text ping fails", async () => {
    mockNotifyProvider.mockResolvedValueOnce({ ok: false, reason: "no_provider_sms_route" });
    const result = await (offerProviderEmailIntro.handler as Handler)(
      { customerEmail: "jane@example.com" },
      null,
    );
    expect(result).toContain("Village Inbox");
  });

  it("fails closed when the inbox task cannot be created", async () => {
    mockCreateInboxTask.mockResolvedValueOnce({ ok: false, reason: "referenced_conversation_not_found" });
    const result = await (offerProviderEmailIntro.handler as Handler)(
      { customerEmail: "jane@example.com" },
      null,
    );
    expect(result).toContain("couldn't set up");
    expect(mockNotifyProvider).not.toHaveBeenCalled();
  });
});
