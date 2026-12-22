// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { findUnique, update } = vi.hoisted(() => ({ findUnique: vi.fn(), update: vi.fn() }));
vi.mock("@/records/lib/prisma", () => ({ prisma: { metaPageConnection: { findUnique, update } } }));

import { findPageConnection, markPageConnectionError } from "@/records/lib/meta/find-page-connection";

describe("Page connection lookups", () => {
  beforeEach(() => vi.clearAllMocks());

  it("finds a connection by its unique Page id, reading only routing fields", async () => {
    findUnique.mockResolvedValue(null);
    await findPageConnection("123");
    expect(findUnique).toHaveBeenCalledWith({
      where: { pageId: "123" },
      select: {
        id: true,
        providerProfileId: true,
        status: true,
        tokenCiphertext: true,
        textingMode: true,
      },
    });
  });

  it("records lastError and never throws", async () => {
    update.mockResolvedValue({ id: "conn_1" });
    await markPageConnectionError("conn_1", "token: META_TOKEN_KEY is not set");
    expect(update.mock.calls[0]![0]).toMatchObject({
      where: { id: "conn_1" },
      data: { lastError: "token: META_TOKEN_KEY is not set" },
    });

    update.mockRejectedValue(new Error("db down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(markPageConnectionError("conn_1", "x")).resolves.toBeUndefined();
    spy.mockRestore();
  });
});
