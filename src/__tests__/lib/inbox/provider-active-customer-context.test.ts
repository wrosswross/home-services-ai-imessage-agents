import { describe, it, expect, vi, beforeEach } from "vitest";

const mockConvContextFindUnique = vi.hoisted(() => vi.fn());
const mockActorFindFirst = vi.hoisted(() => vi.fn());
const mockConversationFindFirst = vi.hoisted(() => vi.fn());
const mockLoadCustomerPreferredLanguage = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversationContext: { findUnique: mockConvContextFindUnique },
    actor: { findFirst: mockActorFindFirst },
    conversation: { findFirst: mockConversationFindFirst },
  },
}));

vi.mock("@/lib/locale/preferred-language", () => ({
  loadCustomerPreferredLanguage: mockLoadCustomerPreferredLanguage,
}));

import { loadProviderActiveCustomerContext } from "@/lib/inbox/provider-active-customer-context";

const PROVIDER_CONV = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CUSTOMER_CONV = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CUSTOMER_ACTOR = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const TENANT = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
  mockLoadCustomerPreferredLanguage.mockResolvedValue("en");
  mockConvContextFindUnique.mockResolvedValue({
    collectedFacts: {
      referencedConversationId: CUSTOMER_CONV,
      customerActorId: CUSTOMER_ACTOR,
      active_customer_summary: "Pressure wash wall and driveway, Sunday June 14",
    },
  });
  mockActorFindFirst.mockResolvedValue({
    firstName: "Walter",
    lastName: null,
    email: "walter@example.com",
    phoneE164: null,
  });
  mockConversationFindFirst.mockResolvedValue({
    primaryChannel: "email",
    messages: [
      {
        channel: "email",
        body: null,
        bodyText: "Are you free next Sunday?",
      },
    ],
  });
});

describe("loadProviderActiveCustomerContext", () => {
  it("loads email-only homeowners whose actor tenantId is null", async () => {
    const result = await loadProviderActiveCustomerContext(PROVIDER_CONV, TENANT);

    expect(result).toMatchObject({
      customerActorId: CUSTOMER_ACTOR,
      referencedConversationId: CUSTOMER_CONV,
      contactDisplayName: "Walter",
      channel: "email",
      email: "walter@example.com",
    });
    expect(mockActorFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: CUSTOMER_ACTOR, kind: "homeowner" },
      }),
    );
  });
});
