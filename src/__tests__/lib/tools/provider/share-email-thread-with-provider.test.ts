import { describe, it, expect, vi, beforeEach } from "vitest";

const mockResolveCustomerEmailThread = vi.hoisted(() => vi.fn());
const mockSetThreadEmailCcPreference = vi.hoisted(() => vi.fn());
const mockExecuteCcProviderHandoff = vi.hoisted(() => vi.fn());
const mockForwardEmailThreadToProvider = vi.hoisted(() => vi.fn());
const mockLoadProviderActiveCustomerContext = vi.hoisted(() => vi.fn());
const mockLoadConversationCustomerFocus = vi.hoisted(() => vi.fn());

vi.mock("@/lib/inbox/resolve-customer-email-thread", () => ({
  resolveCustomerEmailThread: mockResolveCustomerEmailThread,
}));

vi.mock("@/lib/inbox/queries", () => ({
  setThreadEmailCcPreference: mockSetThreadEmailCcPreference,
}));

vi.mock("@/lib/inbox/cc-provider-handoff", () => ({
  executeCcProviderHandoff: mockExecuteCcProviderHandoff,
}));

vi.mock("@/lib/inbox/forward-email-thread", () => ({
  forwardEmailThreadToProvider: mockForwardEmailThreadToProvider,
}));

vi.mock("@/lib/inbox/provider-active-customer-context", () => ({
  loadProviderActiveCustomerContext: mockLoadProviderActiveCustomerContext,
}));

vi.mock("@/lib/inbox/conversation-customer-focus", () => ({
  loadConversationCustomerFocus: mockLoadConversationCustomerFocus,
  refreshConversationFocusFromMessage: vi.fn(),
}));

vi.mock("@/lib/locale/preferred-language", () => ({
  loadProviderPreferredLanguage: vi.fn().mockResolvedValue("en"),
}));

vi.mock("@/lib/context", () => ({
  requireCtx: () => ({
    tenantId: "11111111-1111-4111-8111-111111111111",
    conversationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    actorId: "provider-actor",
  }),
}));

import { shareEmailThreadWithProvider } from "@/lib/tools/provider/share-email-thread-with-provider";

const THREAD = {
  threadId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  customerActorId: "actor-owneriam",
  customerDisplayName: "Walter",
  subject: "Sunday wash",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockLoadProviderActiveCustomerContext.mockResolvedValue(null);
  mockLoadConversationCustomerFocus.mockResolvedValue(null);
  mockResolveCustomerEmailThread.mockResolvedValue({ ok: true, thread: THREAD });
  mockSetThreadEmailCcPreference.mockResolvedValue({
    threadId: THREAD.threadId,
    ccProviderOnThread: true,
    handoffQueued: true,
  });
  mockExecuteCcProviderHandoff.mockResolvedValue({
    ok: true,
    messageId: "msg-1",
    alreadySent: false,
  });
  mockForwardEmailThreadToProvider.mockResolvedValue({ ok: true, messageId: "fwd-1" });
});

describe("share_email_thread_with_provider", () => {
  it("CCs provider on the live thread with warm intro", async () => {
    const result = await shareEmailThreadWithProvider.handler!(
      { mode: "cc_on_thread" },
      null as never,
    );

    expect(mockSetThreadEmailCcPreference).toHaveBeenCalledWith(
      "11111111-1111-4111-8111-111111111111",
      THREAD.threadId,
      true,
    );
    expect(mockExecuteCcProviderHandoff).toHaveBeenCalledWith({
      tenantId: "11111111-1111-4111-8111-111111111111",
      threadId: THREAD.threadId,
    });
    expect(result).toContain("Added you to Walter");
  });

  it("forwards a transcript to the provider email", async () => {
    const result = await shareEmailThreadWithProvider.handler!(
      { mode: "forward_transcript", customerIdentifier: "Walter" },
      null as never,
    );

    expect(mockForwardEmailThreadToProvider).toHaveBeenCalledWith({
      tenantId: "11111111-1111-4111-8111-111111111111",
      threadId: THREAD.threadId,
      customerDisplayName: "Walter",
      subject: "Sunday wash",
    });
    expect(mockExecuteCcProviderHandoff).not.toHaveBeenCalled();
    expect(result).toContain("Emailed you the full thread");
  });
});
