import { describe, it, expect, vi, beforeEach } from "vitest";

const mockConversationFindFirst = vi.hoisted(() => vi.fn());
const mockResolveRelayCustomer = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: { findFirst: mockConversationFindFirst },
    actor: { findFirst: vi.fn() },
  },
}));

vi.mock("@/lib/inbox/resolve-relay-customer", () => ({
  resolveRelayCustomer: mockResolveRelayCustomer,
}));

import { resolveCustomerEmailThread } from "@/lib/inbox/resolve-customer-email-thread";

const TENANT = "11111111-1111-4111-8111-111111111111";
const THREAD = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("resolveCustomerEmailThread", () => {
  it("uses active customer email thread when no identifier is passed", async () => {
    mockConversationFindFirst.mockResolvedValueOnce({
      id: THREAD,
      subject: "Sunday wash",
      participants: [
        {
          actorId: "actor-owneriam",
          actor: { firstName: "Walter", lastName: null },
        },
      ],
    });

    const result = await resolveCustomerEmailThread({
      tenantId: TENANT,
      activeCustomer: {
        customerActorId: "actor-owneriam",
        referencedConversationId: THREAD,
        contactDisplayName: "Walter",
        channel: "email",
        email: "walter@example.com",
        phoneE164: null,
        summary: "Sunday wash",
        preferredLanguage: "en",
      },
      focus: null,
    });

    expect(result).toEqual({
      ok: true,
      thread: {
        threadId: THREAD,
        customerActorId: "actor-owneriam",
        customerDisplayName: "Walter",
        subject: "Sunday wash",
      },
    });
  });
});
