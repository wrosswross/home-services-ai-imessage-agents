// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const m = vi.hoisted(() => ({ findMany: vi.fn(), update: vi.fn() }));
vi.mock("@/records/lib/prisma", () => ({
  prisma: { captureForm: { findMany: m.findMany, update: m.update } },
}));
vi.mock("@/records/lib/posthog/track", () => ({ trackServerEvent: vi.fn() }));

import { defaultQuoteQuizConfig } from "@/records/lib/quote-quiz/config";
import { applyQuoteQuizAccent } from "@/records/lib/quote-quiz/server";

function quizForm(status: "published" | "draft") {
  return {
    id: "form-1",
    status,
    testMode: false,
    updatedAt: new Date(),
    draftSnapshot: { quiz: defaultQuoteQuizConfig("pressure-washing"), theme: { accent: "#1c8041" } },
  };
}

describe("applyQuoteQuizAccent", () => {
  beforeEach(() => {
    m.findMany.mockReset();
    m.update.mockReset().mockResolvedValue({});
  });

  it("puts the color on a published quiz and republishes it", async () => {
    m.findMany.mockResolvedValue([quizForm("published")]);
    await expect(applyQuoteQuizAccent({ providerProfileId: "p1", accent: "#0A1834" })).resolves.toEqual({
      applied: true,
    });
    const data = m.update.mock.calls[0]?.[0].data;
    expect(data.draftSnapshot.theme.accent).toBe("#0a1834");
    expect(data.versions.create.snapshot.theme.accent).toBe("#0a1834");
    expect(data.currentPublishedVersionId).toBe(data.versions.create.id);
  });

  it("updates a draft quiz without publishing it", async () => {
    m.findMany.mockResolvedValue([quizForm("draft")]);
    await applyQuoteQuizAccent({ providerProfileId: "p1", accent: "#012f47" });
    const data = m.update.mock.calls[0]?.[0].data;
    expect(data.draftSnapshot.theme.accent).toBe("#012f47");
    expect(data.versions).toBeUndefined();
  });

  it("ignores colors that no button text can read on", async () => {
    m.findMany.mockResolvedValue([quizForm("published")]);
    await expect(applyQuoteQuizAccent({ providerProfileId: "p1", accent: "#808080" })).resolves.toEqual({
      applied: false,
    });
    expect(m.update).not.toHaveBeenCalled();
  });

  it("does nothing when the owner has no quiz yet", async () => {
    m.findMany.mockResolvedValue([]);
    await expect(applyQuoteQuizAccent({ providerProfileId: "p1", accent: "#0a1834" })).resolves.toEqual({
      applied: false,
    });
  });
});
