import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/env", () => ({
  env: {
    CONTACT_TOKEN_SECRET:
      "test-secret-that-is-at-least-32-characters-long-for-hmac",
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: { update: vi.fn() },
    actor: { findUnique: vi.fn() },
    conversationEvent: { create: vi.fn() },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn() },
}));

const { getProviderPublicContact } = vi.hoisted(() => ({ getProviderPublicContact: vi.fn() }));
vi.mock("@/lib/provider/provider-data", () => ({ getProviderPublicContact }));

import { prisma } from "@/lib/prisma";
import {
  applyContactTokenFromBody,
  extractContactTokenFromBody,
  stripContactTokenFromBody,
} from "@/lib/contact-token-inbound";
import { generateContactToken } from "@/lib/contact-token";

const PROVIDER_ID = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);
  vi.mocked(prisma.actor.findUnique).mockResolvedValue({ firstName: "Mary" } as never);
  vi.mocked(prisma.conversationEvent.create).mockResolvedValue({} as never);
  getProviderPublicContact.mockResolvedValue({
    businessName: "Mike's Plumbing",
    ownerFirstName: "Mike",
    bookingUrl: null,
    phone: null,
    email: null,
  });
});

describe("contact-token-inbound", () => {
  it("extractContactTokenFromBody detects a VILLAGE prefix", () => {
    const token = generateContactToken(PROVIDER_ID);
    expect(extractContactTokenFromBody(`VILLAGE-${token} I need help`)).toBe(token);
  });

  it("stripContactTokenFromBody keeps trailing user text", () => {
    const token = generateContactToken(PROVIDER_ID);
    expect(stripContactTokenFromBody(`VILLAGE-${token} leaky faucet`)).toBe("leaky faucet");
  });

  it("applyContactTokenFromBody links the conversation for homeowner_dm", async () => {
    const token = generateContactToken(PROVIDER_ID);
    const result = await applyContactTokenFromBody({
      conversationId: "conv-1",
      actorId: "actor-1",
      body: `VILLAGE-${token}`,
      mode: "homeowner_dm",
    });

    expect(result?.linkedProviderProfileId).toBe(PROVIDER_ID);
    expect(result?.strippedBody).toBe("Hi");
    // Regression guard: this used to read the provider actor's firstName
    // (the owner's personal name), not the actual business name.
    expect(result?.businessName).toBe("Mike's Plumbing");
    expect(prisma.conversation.update).toHaveBeenCalledWith({
      where: { id: "conv-1" },
      data: { linkedProviderProfileId: PROVIDER_ID },
    });
  });

  it("applyContactTokenFromBody skips non-homeowner modes", async () => {
    const token = generateContactToken(PROVIDER_ID);
    const result = await applyContactTokenFromBody({
      conversationId: "conv-1",
      actorId: "actor-1",
      body: `VILLAGE-${token}`,
      mode: "provider_dm",
    });

    expect(result).toBeNull();
  });
});
