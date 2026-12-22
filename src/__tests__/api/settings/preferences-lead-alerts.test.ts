import { beforeEach, describe, expect, it, vi } from "vitest";

const mockApply = vi.hoisted(() => vi.fn());

vi.mock("@/lib/inbox/api-handler", () => ({
  requireInboxTenant: () => ({ tenantId: "11111111-1111-4111-8111-111111111111" }),
}));
vi.mock("@/lib/provider/apply-preferences-patch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/provider/apply-preferences-patch")>()),
  applyProviderPreferencesPatch: mockApply,
}));
vi.mock("@/lib/locale/preferred-language", () => ({
  loadProviderPreferredLanguage: vi.fn(async () => "en"),
  setProviderPreferredLanguage: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { PATCH } from "@/app/api/settings/preferences/route";

const patch = (body: unknown) =>
  PATCH(
    new Request("http://localhost/api/settings/preferences", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockApply.mockResolvedValue({ leadAlerts: { format: "one_line" } });
});

describe("PATCH /api/settings/preferences lead alerts", () => {
  it("saves lead alert prefs", async () => {
    const res = await patch({ leadAlerts: { format: "one_line" } });
    expect(res.status).toBe(200);
    expect(mockApply).toHaveBeenCalledWith(
      "11111111-1111-4111-8111-111111111111",
      { leadAlerts: { format: "one_line" } },
      expect.objectContaining({ actor: "provider" }),
    );
  });

  it("rejects unknown lead alert keys", async () => {
    expect((await patch({ leadAlerts: { maps: false } })).status).toBe(400);
  });
});
