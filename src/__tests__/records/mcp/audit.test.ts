import { beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: { mcpToolCall: { create: (...a: unknown[]) => create(...a) } },
}));

const ctx = {
  providerProfileId: "profile-a",
  userId: "user-a",
  stytchUserId: "stytch-a",
  scopes: ["village:read"],
  grantId: "grant-a",
  clientId: "client-a",
};

describe("recordMcpToolCall", () => {
  beforeEach(() => {
    create.mockReset();
  });

  it("writes one row with the connection, tool and outcome", async () => {
    create.mockResolvedValue({});
    const { recordMcpToolCall } = await import("@/records/lib/mcp/audit");
    await recordMcpToolCall(ctx, "list_jobs", "ok", Date.now() - 25);
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        providerProfileId: "profile-a",
        grantId: "grant-a",
        clientId: "client-a",
        toolName: "list_jobs",
        outcome: "ok",
        durationMs: expect.any(Number),
      }),
    });
  });

  it("never throws when the write fails", async () => {
    create.mockRejectedValue(new Error("db down"));
    const { recordMcpToolCall } = await import("@/records/lib/mcp/audit");
    await expect(recordMcpToolCall(ctx, "list_jobs", "error", Date.now())).resolves.toBeUndefined();
  });
});
