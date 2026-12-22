import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ findFirst: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { conversation: { findFirst: m.findFirst } } }));

import { loadReferencedThread } from "@/lib/inbox/needs-you";

describe("loadReferencedThread", () => {
  it("finds a shared-number thread linked to the provider (docs/switchboard.md)", async () => {
    m.findFirst.mockResolvedValue(null);
    await loadReferencedThread("pp1", "house-conv", null);
    expect(m.findFirst.mock.calls[0]![0].where).toEqual({
      id: "house-conv",
      active: true,
      OR: [{ tenantId: "pp1" }, { linkedProviderProfileId: "pp1" }],
    });
  });
});
