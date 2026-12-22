import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const mockFindUnique = vi.hoisted(() => vi.fn());
const mockFindFirst = vi.hoisted(() => vi.fn());
const mockUpdate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: {
      findUnique: mockFindUnique,
      findFirst: mockFindFirst,
      update: mockUpdate,
    },
  },
}));

import { findActorByEmail } from "@/lib/identity/find-actor-by-email";

describe("findActorByEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns exact normalized match", async () => {
    mockFindUnique.mockResolvedValueOnce({
      id: "a1",
      kind: "provider",
      tenantId: "t1",
      firstName: "Tobin",
      lastName: "G",
      email: "bgreenwood@example.com",
    });

    const row = await findActorByEmail("Bgreenwood@example.com");
    expect(row?.id).toBe("a1");
    expect(mockFindFirst).not.toHaveBeenCalled();
  });

  it("falls back to case-insensitive match and heals mixed-case storage", async () => {
    mockFindUnique.mockResolvedValueOnce(null);
    mockFindFirst.mockResolvedValueOnce({
      id: "a1",
      kind: "provider",
      tenantId: "t1",
      firstName: "Tobin",
      lastName: "G",
      email: "Bgreenwood@example.com",
    });
    mockUpdate.mockResolvedValueOnce({});

    const row = await findActorByEmail("bgreenwood@example.com");
    expect(row?.email).toBe("bgreenwood@example.com");
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "a1" },
      data: { email: "bgreenwood@example.com" },
    });
  });

  it("on heal unique conflict, prefers the normalized row", async () => {
    mockFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: "winner",
        kind: "homeowner",
        tenantId: null,
        firstName: null,
        lastName: null,
        email: "bgreenwood@example.com",
      });
    mockFindFirst.mockResolvedValueOnce({
      id: "mixed",
      kind: "provider",
      tenantId: "t1",
      firstName: "Tobin",
      lastName: "G",
      email: "Bgreenwood@example.com",
    });
    mockUpdate.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Unique constraint", {
        code: "P2002",
        clientVersion: "test",
      }),
    );

    const row = await findActorByEmail("bgreenwood@example.com");
    expect(row?.id).toBe("winner");
  });
});
