import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: {
    APP_URL: "https://comms.example.com",
    VILLAGE_APP_URL: "https://village.example.com",
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    providerSignupDraft: { findUnique: vi.fn(), update: vi.fn() },
    prospectSampleQuote: { create: vi.fn() },
  },
}));

import { prisma } from "@/lib/prisma";
import { buildProspectTools } from "@/lib/tools/prospect/prospect-tools";

type Handler = (input: unknown) => Promise<unknown>;

function tool(name: string): Handler {
  const found = buildProspectTools("draft-1").find((t) => t.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return (input) => found.handler(input, {});
}

const baseDraft = {
  id: "draft-1",
  phoneE164: "+14045550101",
  firstName: null,
  lastName: null,
  businessName: null,
  email: null,
  serviceArea: null,
  services: [],
  claimedAt: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.providerSignupDraft.findUnique).mockResolvedValue(baseDraft as never);
  vi.mocked(prisma.providerSignupDraft.update).mockImplementation(
    (({ data }: { data: object }) => Promise.resolve({ ...baseDraft, ...data })) as never,
  );
});

describe("prospect tools", () => {
  it("asks for the business name before drafting a sample quote", async () => {
    const result = await tool("draft_sample_quote")({
      customerName: "Dana",
      lineItems: [{ name: "Cleanup", unitPriceCents: 30000, quantity: 1 }],
    });
    expect(result).toMatch(/business name first/);
    expect(prisma.prospectSampleQuote.create).not.toHaveBeenCalled();
  });

  it("drafts a sample quote and returns its PDF link", async () => {
    vi.mocked(prisma.providerSignupDraft.findUnique).mockResolvedValue({
      ...baseDraft,
      businessName: "Chaffee Lawn",
    } as never);
    vi.mocked(prisma.prospectSampleQuote.create).mockResolvedValue({
      token: "tok-1",
      customerName: "Dana",
    } as never);

    const result = await tool("draft_sample_quote")({
      customerName: "Dana",
      lineItems: [{ name: "Mulch", unitPriceCents: 8500, quantity: 4, unitLabel: "yard" }],
    });

    expect(result).toContain("OK:");
    expect(result).toContain("$340");
    expect(result).toContain("https://village.example.com/sample-quote/tok-1");
    expect(result).toContain("Not sent to the customer");
  });

  it("will not issue a signup link without an email", async () => {
    const result = await tool("send_signup_link")({});
    expect(result).toMatch(/Ask for email first/);
    expect(prisma.providerSignupDraft.update).not.toHaveBeenCalled();
  });

  it("issues a /join link once the email is in, with no name asked over text", async () => {
    vi.mocked(prisma.providerSignupDraft.findUnique).mockResolvedValue({
      ...baseDraft,
      email: "emma@example.com",
    } as never);

    const result = await tool("send_signup_link")({});

    expect(result).toMatch(/OK: Signup link \(valid 7 days\): https:\/\/village\.example\.com\/join\//);
  });

  it("records details and reports what is still missing", async () => {
    const result = await tool("record_signup_details")({
      firstName: "Emma",
      businessName: "Chaffee Lawn",
    });
    expect(result).toBe(
      "OK: Saved. Still missing for signup: email, serviceArea, services.",
    );
  });

  it("names the signup link as the next step once the email lands", async () => {
    const result = await tool("record_signup_details")({ email: "emma@example.com" });
    expect(result).toMatch(/Next step: call send_signup_link/);
  });

  it("does not name the link step once the link went out", async () => {
    const sent = { ...baseDraft, signupLinkSentAt: new Date() };
    vi.mocked(prisma.providerSignupDraft.findUnique).mockResolvedValue(sent as never);
    vi.mocked(prisma.providerSignupDraft.update).mockImplementation(
      (({ data }: { data: object }) => Promise.resolve({ ...sent, ...data })) as never,
    );
    const result = await tool("record_signup_details")({ email: "emma@example.com" });
    expect(result).not.toMatch(/Next step/);
  });
});
