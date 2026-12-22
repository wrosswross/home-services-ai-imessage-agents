import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  applyContactTokenFromBody: vi.fn(),
  resolvePendingProviderLink: vi.fn(),
  backfillProviderLink: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/contact-token-inbound", () => ({
  applyContactTokenFromBody: mocks.applyContactTokenFromBody,
}));
vi.mock("@/lib/inbox/backfill-provider-link", () => ({
  resolvePendingProviderLink: mocks.resolvePendingProviderLink,
  backfillProviderLink: mocks.backfillProviderLink,
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: mocks.info, warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/locale/preferred-language", () => ({
  refreshDetectedConversationLanguage: vi.fn(),
}));
vi.mock("@/lib/provider/detect-review-reply", () => ({ detectReviewReply: vi.fn() }));

import { resolveHomeownerProviderLink } from "@/inngest/functions/inbound-turn-prep";

const CTX = {
  conversationId: "conv-1",
  actorId: "actor-1",
  tenantId: "00000000-0000-0000-0000-000000000000",
  mode: "homeowner_dm",
} as never;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.applyContactTokenFromBody.mockResolvedValue(null);
  mocks.resolvePendingProviderLink.mockResolvedValue({ status: "noop" });
  mocks.backfillProviderLink.mockResolvedValue({
    status: "linked",
    linkedProviderProfileId: "college-boys",
    businessName: "College Boys' Home Solutions",
  });
});

describe("resolveHomeownerProviderLink", () => {
  it.each(["WASH", "wash!", "JOIN", " Join "])(
    "skips the customer link for the signup keyword %s (production replay, Oct 30)",
    async (body) => {
      const outcome = await resolveHomeownerProviderLink(CTX, body);
      expect(outcome).toEqual({ kind: "linked", cleanBody: body });
      expect(mocks.backfillProviderLink).not.toHaveBeenCalled();
      expect(mocks.info).toHaveBeenCalledWith("inbound.provider_link_skipped_signup_keyword", {
        conversationId: "conv-1",
      });
    },
  );

  it("still links a past customer who texts anything else", async () => {
    await resolveHomeownerProviderLink(CTX, "Can you come wash my driveway Friday?");
    expect(mocks.backfillProviderLink).toHaveBeenCalledOnce();
  });

  it("still honors a Contact-button token before the keyword check", async () => {
    mocks.applyContactTokenFromBody.mockResolvedValue({
      linkedProviderProfileId: "p-1",
      strippedBody: "hi",
    });
    const outcome = await resolveHomeownerProviderLink(CTX, "VILLAGE-abc hi");
    expect(outcome).toEqual({ kind: "linked", cleanBody: "hi" });
    expect(mocks.backfillProviderLink).not.toHaveBeenCalled();
  });
});
