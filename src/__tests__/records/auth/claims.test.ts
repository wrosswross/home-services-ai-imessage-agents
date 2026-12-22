import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const getClaims = vi.fn();
const providerFindUnique = vi.fn();
const getUserById = vi.fn();
const updateUserById = vi.fn();

vi.mock("@/records/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getClaims } }),
}));

vi.mock("@/records/lib/supabase/admin", () => ({
  getSupabaseAdminClient: () => ({
    auth: {
      admin: {
        getUserById,
        updateUserById,
      },
    },
  }),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    providerProfile: { findUnique: providerFindUnique },
  },
}));

describe("getAuthClaims", () => {
  beforeEach(() => {
    vi.resetModules();
    getClaims.mockReset();
    providerFindUnique.mockReset();
    getUserById.mockReset();
    updateUserById.mockReset();
  });

  it("returns null when getClaims has no sub", async () => {
    getClaims.mockResolvedValueOnce({ data: { claims: {} }, error: null });
    const { getAuthClaims } = await import("@/records/lib/auth/claims");
    expect(await getAuthClaims()).toBeNull();
  });

  it("returns userId and claims when sub is present", async () => {
    getClaims.mockResolvedValueOnce({
      data: { claims: { sub: "u1", email: "a@b.c" } },
      error: null,
    });
    const { getAuthClaims } = await import("@/records/lib/auth/claims");
    expect(await getAuthClaims()).toEqual({
      userId: "u1",
      claims: { sub: "u1", email: "a@b.c" },
    });
  });
});

describe("requireAuthUser", () => {
  beforeEach(() => {
    vi.resetModules();
    getClaims.mockReset();
  });

  it("returns 401 apiError when unauthenticated", async () => {
    getClaims.mockResolvedValueOnce({ data: { claims: null }, error: null });
    const { requireAuthUser, isAuthError } = await import("@/records/lib/auth/claims");
    const result = await requireAuthUser();
    expect(isAuthError(result)).toBe(true);
    if (isAuthError(result)) {
      expect(result).toBeInstanceOf(NextResponse);
      expect(result.status).toBe(401);
    }
  });

  it("returns userId when authenticated", async () => {
    getClaims.mockResolvedValueOnce({
      data: { claims: { sub: "u1" } },
      error: null,
    });
    const { requireAuthUser, isAuthError } = await import("@/records/lib/auth/claims");
    const result = await requireAuthUser();
    expect(isAuthError(result)).toBe(false);
    if (!isAuthError(result)) {
      expect(result).toEqual({ userId: "u1" });
    }
  });
});

describe("requireAuthClaims", () => {
  beforeEach(() => {
    vi.resetModules();
    getClaims.mockReset();
  });

  it("returns 401 apiError when unauthenticated", async () => {
    getClaims.mockResolvedValueOnce({ data: { claims: null }, error: null });
    const { requireAuthClaims, isAuthError } = await import("@/records/lib/auth/claims");
    const result = await requireAuthClaims();
    expect(isAuthError(result)).toBe(true);
    if (isAuthError(result)) {
      expect(result.status).toBe(401);
    }
  });

  it("returns userId and claims from a single verification", async () => {
    // The point of this helper: routes previously called requireAuthUser() and
    // then getAuthClaims(), verifying the JWT twice on every request.
    getClaims.mockResolvedValueOnce({
      data: { claims: { sub: "u1", email: "a@b.c" } },
      error: null,
    });
    const { requireAuthClaims, isAuthError } = await import("@/records/lib/auth/claims");
    const result = await requireAuthClaims();
    expect(isAuthError(result)).toBe(false);
    if (!isAuthError(result)) {
      expect(result.userId).toBe("u1");
      expect(result.claims.email).toBe("a@b.c");
    }
    expect(getClaims).toHaveBeenCalledTimes(1);
  });
});

describe("requireProviderProfileId", () => {
  beforeEach(() => {
    vi.resetModules();
    providerFindUnique.mockReset();
  });

  it("prefers provider_profile_id from JWT app_metadata", async () => {
    const { requireProviderProfileId } = await import("@/records/lib/auth/claims");
    const id = await requireProviderProfileId("u1", {
      app_metadata: { provider_profile_id: "p-claim" },
    });
    expect(id).toBe("p-claim");
    expect(providerFindUnique).not.toHaveBeenCalled();
  });

  it("falls back to Prisma when claim is missing", async () => {
    providerFindUnique.mockResolvedValueOnce({ id: "p-db" });
    const { requireProviderProfileId } = await import("@/records/lib/auth/claims");
    const id = await requireProviderProfileId("u1", { app_metadata: {} });
    expect(id).toBe("p-db");
    expect(providerFindUnique).toHaveBeenCalledWith({
      where: { userId: "u1" },
      select: { id: true },
    });
  });

  it("throws when claim and DB lookup both miss", async () => {
    providerFindUnique.mockResolvedValueOnce(null);
    const { requireProviderProfileId } = await import("@/records/lib/auth/claims");
    await expect(requireProviderProfileId("u1", { app_metadata: {} })).rejects.toThrow(
      "Provider profile not found",
    );
  });
});

describe("stampProviderProfileClaim", () => {
  beforeEach(() => {
    vi.resetModules();
    getUserById.mockReset();
    updateUserById.mockReset();
  });

  it("merges provider_profile_id into existing app_metadata", async () => {
    getUserById.mockResolvedValueOnce({
      data: { user: { app_metadata: { provider: "email", foo: "bar" } } },
      error: null,
    });
    updateUserById.mockResolvedValueOnce({ data: {}, error: null });
    const { stampProviderProfileClaim } = await import("@/records/lib/auth/claims");
    const result = await stampProviderProfileClaim("u1", "p1");
    expect(result).toEqual({ ok: true });
    expect(updateUserById).toHaveBeenCalledWith("u1", {
      app_metadata: {
        provider: "email",
        foo: "bar",
        provider_profile_id: "p1",
      },
    });
  });
});
