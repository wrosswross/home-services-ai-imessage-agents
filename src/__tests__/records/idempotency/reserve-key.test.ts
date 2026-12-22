import { beforeEach, describe, expect, it, vi } from "vitest";

const { create, findUnique, update, del } = vi.hoisted(() => ({
  create: vi.fn(),
  findUnique: vi.fn(),
  update: vi.fn(),
  del: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: { mcpIdempotencyKey: { create, findUnique, update, delete: del } },
}));

import { completeKey, releaseKey, reserveKey } from "@/records/lib/idempotency/reserve-key";

const ref = { providerProfileId: "p1", toolName: "confirm_page_update", key: "nonce-1" };

beforeEach(() => vi.clearAllMocks());

describe("reserveKey", () => {
  it("inserts the key before any work runs", async () => {
    create.mockResolvedValue({});
    expect(await reserveKey(ref)).toEqual({ reserved: true });
    expect(create).toHaveBeenCalledWith({ data: { ...ref, result: { __pending__: true } } });
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("reports a run still in progress, and replays a finished one", async () => {
    create.mockRejectedValue({ code: "P2002" });
    findUnique.mockResolvedValueOnce({ result: { __pending__: true } });
    expect(await reserveKey(ref)).toEqual({ reserved: false, result: null });
    findUnique.mockResolvedValueOnce({ result: { summary: "done" } });
    expect(await reserveKey(ref)).toEqual({ reserved: false, result: { summary: "done" } });
  });

  it("does not hide other database errors", async () => {
    create.mockRejectedValue(new Error("connection lost"));
    await expect(reserveKey(ref)).rejects.toThrow("connection lost");
  });

  it("stores the result, or frees the key for a retry", async () => {
    await completeKey(ref, { summary: "ok" });
    expect(update).toHaveBeenCalledWith({
      where: { providerProfileId_toolName_key: ref },
      data: { result: { summary: "ok" } },
    });
    await releaseKey(ref);
    expect(del).toHaveBeenCalledWith({ where: { providerProfileId_toolName_key: ref } });
  });
});
