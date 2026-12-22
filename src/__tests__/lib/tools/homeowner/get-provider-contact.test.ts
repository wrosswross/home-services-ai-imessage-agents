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

import { getProviderContact } from "@/lib/tools/homeowner/get-provider-contact";

type Handler = (input: unknown, opts: unknown) => Promise<string>;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("get_provider_contact", () => {
  it("returns booking link and phone when both are set", async () => {
    mockGetContact.mockResolvedValueOnce({
      businessName: "Shine Co",
      ownerFirstName: "Drew",
      bookingUrl: "https://village.example.com/s/shine-co",
      phone: "+14045550100",
      email: "drew@shine.example.com",
    });

    const result = await (getProviderContact.handler as Handler)({}, null);
    expect(result).toContain("https://village.example.com/s/shine-co");
    expect(result).toContain("+14045550100");
    expect(result).toContain("Shine Co");
  });

  it("tells the agent to offer a callback when booking link is missing", async () => {
    mockGetContact.mockResolvedValueOnce({
      businessName: "Shine Co",
      ownerFirstName: "Drew",
      bookingUrl: null,
      phone: "+14045550100",
      email: null,
    });

    const result = await (getProviderContact.handler as Handler)({}, null);
    expect(result).toContain("not set up yet");
    expect(result).toContain("+14045550100");
  });

  it("handles a missing provider gracefully", async () => {
    mockGetContact.mockResolvedValueOnce(null);
    const result = await (getProviderContact.handler as Handler)({}, null);
    expect(result).toContain("couldn't find");
  });
});
