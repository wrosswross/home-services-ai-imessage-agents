import { describe, it, expect, vi, beforeEach } from "vitest";

const mockLoadLanguage = vi.hoisted(() => vi.fn());

vi.mock("@/lib/locale/preferred-language", () => ({
  loadProviderPreferredLanguage: mockLoadLanguage,
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }));

import { documentPreviewQuestion } from "@/lib/delivery/document-preview-question";

const CTX = {
  tenantId: "tenant-A",
  conversationId: "conv-1",
  mode: "provider_dm" as const,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("documentPreviewQuestion", () => {
  it("asks in Spanish for a Spanish-speaking provider", async () => {
    mockLoadLanguage.mockResolvedValueOnce("es");

    expect(await documentPreviewQuestion(CTX)).toBe("¿Quieres algún cambio, o la envío?");
    expect(mockLoadLanguage).toHaveBeenCalledWith("tenant-A", "conv-1");
  });

  it("asks in English by default", async () => {
    mockLoadLanguage.mockResolvedValueOnce("en");

    expect(await documentPreviewQuestion(CTX)).toBe("Want any changes, or should I send it?");
  });

  it("only reads detected language from the provider's own DM thread", async () => {
    mockLoadLanguage.mockResolvedValueOnce("en");

    await documentPreviewQuestion({ ...CTX, mode: "customer_group" });

    expect(mockLoadLanguage).toHaveBeenCalledWith("tenant-A", undefined);
  });

  it("falls back to English when the language lookup fails", async () => {
    mockLoadLanguage.mockRejectedValueOnce(new Error("db down"));

    expect(await documentPreviewQuestion(CTX)).toBe("Want any changes, or should I send it?");
  });
});
