import { beforeEach, describe, expect, it, vi } from "vitest";

const tokenFindUnique = vi.fn();
const tokenUpdateMany = vi.fn();
const tokenUpdate = vi.fn();
const tokenCreate = vi.fn();
const tokenFindMany = vi.fn();
const userFindUnique = vi.fn();
const userUpdate = vi.fn();
const profileFindUnique = vi.fn();
const queryRaw = vi.fn();
const updateUserById = vi.fn();
const trackServerEvent = vi.fn();

vi.mock("@/records/lib/prisma", () => {
  const ownerClaimToken = {
    findUnique: (a: unknown) => tokenFindUnique(a),
    updateMany: (a: unknown) => tokenUpdateMany(a),
    update: (a: unknown) => tokenUpdate(a),
    create: (a: unknown) => tokenCreate(a),
    findMany: (a: unknown) => tokenFindMany(a),
  };
  return {
    prisma: {
      ownerClaimToken,
      user: {
        findUnique: (a: unknown) => userFindUnique(a),
        update: (a: unknown) => userUpdate(a),
      },
      providerProfile: { findUnique: (a: unknown) => profileFindUnique(a) },
      $queryRaw: (...a: unknown[]) => queryRaw(...a),
      $transaction: (fn: (tx: { ownerClaimToken: typeof ownerClaimToken }) => Promise<unknown>) =>
        fn({ ownerClaimToken }),
    },
  };
});
vi.mock("@/records/lib/supabase/admin", () => ({
  getSupabaseAdminClient: () => ({
    auth: { admin: { updateUserById: (...a: unknown[]) => updateUserById(...a) } },
  }),
}));
vi.mock("@/records/lib/posthog/track", () => ({
  trackServerEvent: (...a: unknown[]) => trackServerEvent(...a),
}));

import {
  completeOwnerClaim,
  issueClaimForOwner,
  issueClaimForSlug,
  issueOwnerClaim,
  loadOwnerClaim,
  OwnerClaimError,
} from "@/records/lib/owner-claim/claim";
import { hashClaimToken, newClaimToken } from "@/records/lib/owner-claim/token";

const NOW = new Date("2026-11-17T05:00:00Z");
const LATER = new Date("2026-11-30T05:00:00Z");

function openRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "claim-1",
    userId: "user-1",
    providerProfileId: "profile-1",
    expiresAt: LATER,
    claimedAt: null,
    providerProfile: { businessName: "EG Landscaping", slug: "eg-landscaping" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  userFindUnique.mockResolvedValue({ firstName: "Ethan", phone: "+19091000001" });
  tokenUpdateMany.mockResolvedValue({ count: 1 });
  updateUserById.mockResolvedValue({ error: null });
});

describe("issueOwnerClaim", () => {
  it("retires older open links and stores only the token hash, valid for 14 days", async () => {
    const issued = await issueOwnerClaim({
      userId: "user-1",
      providerProfileId: "profile-1",
      createdByUserId: "admin-1",
      now: NOW,
    });
    expect(tokenUpdateMany).toHaveBeenCalledWith({
      where: { userId: "user-1", claimedAt: null, expiresAt: { gt: NOW } },
      data: { expiresAt: NOW },
    });
    const data = tokenCreate.mock.calls[0]?.[0].data;
    expect(data.tokenHash).toBe(hashClaimToken(issued.token));
    expect(JSON.stringify(data)).not.toContain(issued.token);
    expect(issued.expiresAt.toISOString()).toBe("2026-12-01T05:00:00.000Z");
  });
});

describe("loadOwnerClaim", () => {
  it("returns the business and owner for an open link", async () => {
    const { token } = newClaimToken();
    tokenFindUnique.mockResolvedValue(openRow());
    await expect(loadOwnerClaim(token, NOW)).resolves.toMatchObject({
      businessName: "EG Landscaping",
      slug: "eg-landscaping",
      firstName: "Ethan",
      phoneE164: "+19091000001",
    });
  });

  it("returns null for used, expired and malformed links", async () => {
    const { token } = newClaimToken();
    tokenFindUnique.mockResolvedValueOnce(openRow({ claimedAt: NOW }));
    await expect(loadOwnerClaim(token, NOW)).resolves.toBeNull();
    tokenFindUnique.mockResolvedValueOnce(openRow({ expiresAt: NOW }));
    await expect(loadOwnerClaim(token, NOW)).resolves.toBeNull();
    await expect(loadOwnerClaim("nope", NOW)).resolves.toBeNull();
    expect(tokenFindUnique).toHaveBeenCalledTimes(2);
  });
});

describe("completeOwnerClaim", () => {
  it("marks the link used, sets the password, records terms and returns the phone", async () => {
    const { token } = newClaimToken();
    tokenFindUnique.mockResolvedValue(openRow());
    const result = await completeOwnerClaim({ token, password: "lawn-care-2026", now: NOW });
    expect(result).toEqual({ phoneE164: "+19091000001", providerProfileId: "profile-1" });
    expect(tokenUpdateMany).toHaveBeenCalledWith({
      where: { id: "claim-1", claimedAt: null, expiresAt: { gt: NOW } },
      data: { claimedAt: NOW },
    });
    expect(updateUserById).toHaveBeenCalledWith("user-1", { password: "lawn-care-2026" });
    expect(userUpdate.mock.calls[0]?.[0].data.termsAcceptedAt).toEqual(NOW);
  });

  it("saves the claim link's language as the owner's app language", async () => {
    const { token } = newClaimToken();
    tokenFindUnique.mockResolvedValue(openRow());
    await completeOwnerClaim({ token, password: "lawn-care-2026", locale: "es", now: NOW });
    expect(updateUserById).toHaveBeenCalledWith("user-1", {
      password: "lawn-care-2026",
      user_metadata: { locale: "es" },
    });
  });

  it("refuses a second claim that lost the race", async () => {
    const { token } = newClaimToken();
    tokenFindUnique.mockResolvedValue(openRow());
    tokenUpdateMany.mockResolvedValue({ count: 0 });
    await expect(
      completeOwnerClaim({ token, password: "lawn-care-2026", now: NOW }),
    ).rejects.toMatchObject({
      code: "gone",
      status: 410,
    });
    expect(updateUserById).not.toHaveBeenCalled();
  });

  it("gives the link back when the password can't be set", async () => {
    const { token } = newClaimToken();
    tokenFindUnique.mockResolvedValue(openRow());
    updateUserById.mockResolvedValue({ error: { message: "weak" } });
    await expect(
      completeOwnerClaim({ token, password: "lawn-care-2026", now: NOW }),
    ).rejects.toBeInstanceOf(OwnerClaimError);
    expect(tokenUpdate).toHaveBeenCalledWith({
      where: { id: "claim-1" },
      data: { claimedAt: null },
    });
    expect(userUpdate).not.toHaveBeenCalled();
  });
});

describe("issueClaimForSlug", () => {
  it("issues a link for an owner who has never signed in", async () => {
    profileFindUnique.mockResolvedValue({
      id: "profile-1",
      userId: "user-1",
      businessName: "EG Landscaping",
    });
    queryRaw.mockResolvedValue([{ last_sign_in_at: null }]);
    const issued = await issueClaimForSlug({ slug: "eg-landscaping", createdByUserId: "admin-1" });
    expect(issued.businessName).toBe("EG Landscaping");
    expect(tokenCreate).toHaveBeenCalledTimes(1);
  });

  it("refuses owners who already sign in", async () => {
    profileFindUnique.mockResolvedValue({
      id: "profile-1",
      userId: "user-1",
      businessName: "EG Landscaping",
    });
    queryRaw.mockResolvedValue([{ last_sign_in_at: NOW }]);
    await expect(
      issueClaimForSlug({ slug: "eg-landscaping", createdByUserId: "admin-1" }),
    ).rejects.toMatchObject({ code: "already_signed_in", status: 409 });
    expect(tokenCreate).not.toHaveBeenCalled();
  });

  it("404s an unknown page address", async () => {
    profileFindUnique.mockResolvedValue(null);
    await expect(
      issueClaimForSlug({ slug: "nobody", createdByUserId: "admin-1" }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
  });
});

describe("issueClaimForOwner", () => {
  const PROFILE = {
    id: "profile-1",
    userId: "user-1",
    slug: "eg-landscaping",
    user: { phone: "+19091000001" },
  };
  const setupLink = {
    createdByUserId: "admin-1",
    createdAt: new Date("2026-11-01T05:00:00Z"),
    claimedAt: null,
  };

  it("sends a fresh link for an unclaimed admin setup, keeping the original admin", async () => {
    profileFindUnique.mockResolvedValue(PROFILE);
    tokenFindMany.mockResolvedValue([setupLink]);
    queryRaw.mockResolvedValue([{ last_sign_in_at: null }]);
    const issued = await issueClaimForOwner({ providerProfileId: "profile-1", now: NOW });
    expect(issued).toMatchObject({ slug: "eg-landscaping", phoneE164: "+19091000001" });
    expect(tokenCreate.mock.calls[0]?.[0].data.createdByUserId).toBe("admin-1");
  });

  it("refuses self-signup accounts, claimed accounts and owners who already sign in", async () => {
    profileFindUnique.mockResolvedValue(PROFILE);
    tokenFindMany.mockResolvedValueOnce([]);
    await expect(
      issueClaimForOwner({ providerProfileId: "profile-1", now: NOW }),
    ).rejects.toMatchObject({ code: "not_found" });
    tokenFindMany.mockResolvedValueOnce([{ ...setupLink, claimedAt: NOW }]);
    await expect(
      issueClaimForOwner({ providerProfileId: "profile-1", now: NOW }),
    ).rejects.toMatchObject({ code: "already_signed_in" });
    tokenFindMany.mockResolvedValueOnce([setupLink]);
    queryRaw.mockResolvedValueOnce([{ last_sign_in_at: NOW }]);
    await expect(
      issueClaimForOwner({ providerProfileId: "profile-1", now: NOW }),
    ).rejects.toMatchObject({ code: "already_signed_in" });
    expect(tokenCreate).not.toHaveBeenCalled();
  });

  it("refuses before making a link when the number to text is not the owner's", async () => {
    profileFindUnique.mockResolvedValue(PROFILE);
    tokenFindMany.mockResolvedValue([setupLink]);
    queryRaw.mockResolvedValue([{ last_sign_in_at: null }]);
    await expect(
      issueClaimForOwner({
        providerProfileId: "profile-1",
        expectedPhoneE164: "+15555550123",
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: "wrong_phone", status: 422 });
    expect(tokenUpdateMany).not.toHaveBeenCalled();
    expect(tokenCreate).not.toHaveBeenCalled();
    await expect(
      issueClaimForOwner({
        providerProfileId: "profile-1",
        expectedPhoneE164: "(909) 100-0001",
        now: NOW,
      }),
    ).resolves.toMatchObject({ phoneE164: "+19091000001" });
  });

  it("stops after three links in a day", async () => {
    profileFindUnique.mockResolvedValue(PROFILE);
    const recent = { ...setupLink, createdAt: new Date(NOW.getTime() - 60 * 60 * 1000) };
    tokenFindMany.mockResolvedValue([setupLink, recent, recent, recent]);
    await expect(
      issueClaimForOwner({ providerProfileId: "profile-1", now: NOW }),
    ).rejects.toMatchObject({ code: "rate_limited", status: 429 });
    expect(tokenCreate).not.toHaveBeenCalled();
  });
});
