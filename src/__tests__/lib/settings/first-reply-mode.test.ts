import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { providerPreferences: { findUnique: mockFindUnique } } }));

import { loadFirstReplyMode } from "@/lib/settings/first-reply-mode";

const TENANT = "11111111-1111-4111-8111-111111111111";

beforeEach(() => vi.clearAllMocks());

describe("loadFirstReplyMode", () => {
  it("existing owner (pinned to group by the migration) stays group", async () => {
    mockFindUnique.mockResolvedValue({ firstReplyMode: "group" });
    await expect(loadFirstReplyMode(TENANT)).resolves.toBe("group");
    expect(mockFindUnique).toHaveBeenCalledWith({
      where: { tenantId: TENANT },
      select: { firstReplyMode: true },
    });
  });

  it("new owner (row created with the column default) is direct", async () => {
    mockFindUnique.mockResolvedValue({ firstReplyMode: "direct" });
    await expect(loadFirstReplyMode(TENANT)).resolves.toBe("direct");
  });

  it("no preferences row yet is a brand-new owner: direct", async () => {
    mockFindUnique.mockResolvedValue(null);
    await expect(loadFirstReplyMode(TENANT)).resolves.toBe("direct");
  });

  it("a read failure keeps today's group path", async () => {
    mockFindUnique.mockRejectedValue(new Error("db down"));
    await expect(loadFirstReplyMode(TENANT)).resolves.toBe("group");
  });
});
