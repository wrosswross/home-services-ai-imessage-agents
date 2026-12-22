import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: {
    APP_URL: "https://comms.example.com",
    VILLAGE_APP_URL: "https://village.example.com",
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { providerSignupDraft: { update: vi.fn() } },
}));

import type { ProviderSignupDraft } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import {
  hashSignupToken,
  issueSignupLink,
  missingSignupFields,
  signupDraftServicePrices,
  signupDraftServices,
  updateSignupDraft,
} from "@/lib/prospect/draft";

function draft(patch: Partial<ProviderSignupDraft> = {}): ProviderSignupDraft {
  return {
    id: "draft-1",
    phoneE164: "+14045550101",
    conversationId: "conv-1",
    firstName: null,
    lastName: null,
    businessName: null,
    email: null,
    serviceArea: null,
    services: [],
    bio: null,
    signupTokenHash: null,
    signupTokenExpiresAt: null,
    signupLinkSentAt: null,
    claimedAt: null,
    claimedProviderProfileId: null,
    homeBaseAddress: null,
    homeBaseLat: null,
    homeBaseLng: null,
    googlePlaceId: null,
    reviewsQuery: null,
    reviewsCardToken: null,
    customersToken: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...patch,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.providerSignupDraft.update).mockResolvedValue(draft() as never);
});

describe("missingSignupFields", () => {
  it("lists every text-collected field on a fresh draft", () => {
    expect(missingSignupFields(draft())).toEqual([
      "businessName",
      "email",
      "serviceArea",
      "services",
    ]);
  });

  it("never asks for their name: the /join form collects it", () => {
    expect(missingSignupFields(draft())).not.toContain("firstName");
    expect(missingSignupFields(draft())).not.toContain("lastName");
  });

  it("is empty once everything is in", () => {
    expect(
      missingSignupFields(
        draft({
          firstName: "Emma",
          lastName: "Chaffee",
          businessName: "Chaffee Lawn",
          email: "emma@example.com",
          serviceArea: "Decatur, GA",
          services: ["lawn care"],
        }),
      ),
    ).toEqual([]);
  });
});

describe("updateSignupDraft", () => {
  it("never erases with blanks, lowercases email, and merges services", async () => {
    await updateSignupDraft(draft({ services: ["lawn care"] }), {
      firstName: "  ",
      email: "Emma@Example.com",
      services: ["mulch", "lawn care"],
    });

    expect(prisma.providerSignupDraft.update).toHaveBeenCalledWith({
      where: { id: "draft-1" },
      data: {
        firstName: undefined,
        lastName: undefined,
        businessName: undefined,
        email: "emma@example.com",
        serviceArea: undefined,
        bio: undefined,
        services: ["lawn care", "mulch"],
      },
    });
  });
});

describe("service prices", () => {
  it("upgrades a named service with the price they texted and keeps the rest", async () => {
    await updateSignupDraft(draft({ services: ["Driveway wash", "mulch"] }), {
      services: ["gutter cleaning"],
      servicePrices: [
        { name: "driveway wash", priceCents: 15000 },
        { name: "Deck stain", priceCents: 300, pricingType: "per_unit", unitLabel: " sq ft " },
        { name: "Bad", priceCents: 12.5 },
      ],
    });
    const data = vi.mocked(prisma.providerSignupDraft.update).mock.calls[0]![0].data as {
      services: unknown;
    };
    expect(data.services).toEqual([
      { name: "driveway wash", priceCents: 15000, pricingType: "flat", unitLabel: null },
      "mulch",
      "gutter cleaning",
      { name: "Deck stain", priceCents: 300, pricingType: "per_unit", unitLabel: "sq ft" },
    ]);
  });

  it("reads names and prices back from mixed entries", () => {
    const d = draft({
      services: ["mulch", { name: "Driveway wash", priceCents: 15000, pricingType: "flat", unitLabel: null }],
    });
    expect(signupDraftServices(d)).toEqual(["mulch", "Driveway wash"]);
    expect(signupDraftServicePrices(d)).toEqual([
      { name: "Driveway wash", priceCents: 15000, pricingType: "flat", unitLabel: null },
    ]);
    expect(missingSignupFields(d)).not.toContain("services");
  });
});

describe("issueSignupLink", () => {
  it("stores only the token hash and returns a /join link that expires in 7 days", async () => {
    const now = new Date("2026-10-02T12:00:00.000Z");
    const { url, expiresAt } = await issueSignupLink(draft(), now);

    expect(url).toMatch(/^https:\/\/village\.example\.com\/join\/[A-Za-z0-9_-]{32}$/);
    const token = url.split("/join/")[1]!;
    expect(expiresAt.toISOString()).toBe("2026-10-09T12:00:00.000Z");
    expect(prisma.providerSignupDraft.update).toHaveBeenCalledWith({
      where: { id: "draft-1" },
      data: {
        signupTokenHash: hashSignupToken(token),
        signupTokenExpiresAt: expiresAt,
        signupLinkSentAt: now,
      },
    });
    const data = vi.mocked(prisma.providerSignupDraft.update).mock.calls[0]![0].data;
    expect(JSON.stringify(data)).not.toContain(token);
  });
});
