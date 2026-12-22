import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const queryRaw = vi.hoisted(() => vi.fn());

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    $queryRaw: queryRaw,
  },
}));

import { hasActiveEmailInbox } from "@/records/lib/comms/provisioning";

describe("hasActiveEmailInbox", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns true when an active email endpoint exists", async () => {
    queryRaw.mockResolvedValueOnce([{ exists: true }]);
    await expect(hasActiveEmailInbox("tenant-1")).resolves.toBe(true);
  });

  it("returns false when no active email endpoint exists", async () => {
    queryRaw.mockResolvedValueOnce([{ exists: false }]);
    await expect(hasActiveEmailInbox("tenant-1")).resolves.toBe(false);
  });

  it("returns false when the query returns no rows", async () => {
    queryRaw.mockResolvedValueOnce([]);
    await expect(hasActiveEmailInbox("tenant-1")).resolves.toBe(false);
  });
});
