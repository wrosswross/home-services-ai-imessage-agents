import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetContact = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/provider-data", () => ({
  getProviderPublicContact: mockGetContact,
}));

vi.mock("@/lib/tools/homeowner/provider-link", () => ({
  loadLinkedProviderProfileId: vi.fn(async () => null),
  resolveProviderProfileId: (
    _input: string | undefined,
    tenantId: string,
  ) => tenantId,
}));

vi.mock("@/lib/context", () => ({
  requireCtx: () => ({
    tenantId: "11111111-1111-4111-8111-111111111111",
    conversationId: "22222222-2222-4222-8222-222222222222",
    actorId: "33333333-3333-4333-8333-333333333333",
  }),
}));

import { getProviderEmail } from "@/lib/tools/homeowner/get-provider-email";

type Handler = (input: unknown, opts: unknown) => Promise<string>;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("get_provider_email", () => {
  it("returns the provider's direct email", async () => {
    mockGetContact.mockResolvedValueOnce({
      businessName: "Shine Co",
      ownerFirstName: "Drew",
      bookingUrl: null,
      phone: null,
      email: "drew@shine.example.com",
    });

    const result = await (getProviderEmail.handler as Handler)({}, null);
    expect(result).toContain("drew@shine.example.com");
    expect(result).toContain("Shine Co");
  });

  it("offers an introduction when no email is on file", async () => {
    mockGetContact.mockResolvedValueOnce({
      businessName: "Shine Co",
      ownerFirstName: "Drew",
      bookingUrl: null,
      phone: null,
      email: null,
    });

    const result = await (getProviderEmail.handler as Handler)({}, null);
    expect(result).toContain("doesn't have an email on file");
  });
});
