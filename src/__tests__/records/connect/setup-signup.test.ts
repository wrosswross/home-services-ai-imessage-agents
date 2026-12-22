import { beforeEach, describe, expect, it, vi } from "vitest";

const queryRaw = vi.fn();
const draftFindFirst = vi.fn();
const draftUpdate = vi.fn();
const userFindFirst = vi.fn();
const userFindUnique = vi.fn();
const userCreate = vi.fn();
const roleCreate = vi.fn();
const profileCreate = vi.fn();
const profileFindUnique = vi.fn();
const createUser = vi.fn();
const updateUserById = vi.fn();
const applyBusinessSetup = vi.fn();
const emitProviderOnboardedIfNeeded = vi.fn();
const stampProviderProfileClaim = vi.fn();

vi.mock("@/records/lib/prisma", () => {
  const tx = {
    user: { create: (a: unknown) => userCreate(a) },
    userRole: { create: (a: unknown) => roleCreate(a) },
    providerProfile: { create: (a: unknown) => profileCreate(a) },
    mcpSetupDraft: { update: (a: unknown) => draftUpdate(a) },
  };
  return {
    prisma: {
      $queryRaw: (...a: unknown[]) => queryRaw(...a),
      mcpSetupDraft: { findFirst: (a: unknown) => draftFindFirst(a) },
      user: {
        findFirst: (a: unknown) => userFindFirst(a),
        findUnique: (a: unknown) => userFindUnique(a),
      },
      providerProfile: { findUnique: (a: unknown) => profileFindUnique(a) },
      $transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    },
  };
});
vi.mock("@/records/lib/supabase/admin", () => ({
  getSupabaseAdminClient: () => ({
    auth: {
      admin: {
        createUser: (a: unknown) => createUser(a),
        updateUserById: (...a: unknown[]) => updateUserById(...a),
      },
    },
  }),
}));
vi.mock("@/records/lib/mcp/tools/save-business-setup", () => ({
  applyBusinessSetup: (...a: unknown[]) => applyBusinessSetup(...a),
}));
vi.mock("@/records/lib/onboarding/signup-rank", () => ({
  isExcludedFromSignupRank: () => false,
  allocateNextSignupRank: async () => 42,
}));
vi.mock("@/records/lib/tier/beta", () => ({ betaEnrollmentCreateData: () => ({ planSource: "beta" }) }));
vi.mock("@/records/lib/comms/emit-provider-onboarded", () => ({
  emitProviderOnboardedIfNeeded: (...a: unknown[]) => emitProviderOnboardedIfNeeded(...a),
}));
vi.mock("@/records/lib/posthog/track", () => ({ trackServerEvent: async () => {} }));
vi.mock("@/records/lib/posthog/group", () => ({ identifyProviderGroup: async () => {} }));
vi.mock("@/records/lib/auth/claims", () => ({
  stampProviderProfileClaim: (...a: unknown[]) => stampProviderProfileClaim(...a),
}));

import { finishSetupSignIn, startSetupSignIn } from "@/records/lib/connect/setup-signup";

const PHONE = "+14045550101";
const draft = {
  id: "draft-1",
  phoneE164: PHONE,
  email: "avery@example.com",
  firstName: "Avery",
  lastName: "Reyes",
  businessName: "Avery's Junk Haulin' LLC",
  answers: { businessName: "Avery's Junk Haulin' LLC", serviceAreaZips: ["11211"] },
};

describe("connect sign-in with an AI setup draft", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryRaw.mockResolvedValue([]);
    userFindFirst.mockResolvedValue(null);
    userFindUnique.mockResolvedValue(null);
    profileFindUnique.mockResolvedValue(null);
    createUser.mockResolvedValue({ data: { user: { id: "auth-1" } }, error: null });
    updateUserById.mockResolvedValue({ error: null });
    profileCreate.mockResolvedValue({ id: "profile-1" });
    stampProviderProfileClaim.mockResolvedValue({ ok: true });
  });

  describe("start", () => {
    it("signs in a phone that already has a login", async () => {
      queryRaw.mockResolvedValueOnce([{ id: "auth-1" }]);
      expect(await startSetupSignIn(PHONE)).toEqual({ mode: "existing" });
      expect(createUser).not.toHaveBeenCalled();
    });

    it("turns away a new phone with no setup draft", async () => {
      draftFindFirst.mockResolvedValue(null);
      expect(await startSetupSignIn(PHONE)).toEqual({ mode: "none" });
      expect(createUser).not.toHaveBeenCalled();
    });

    it("stops when the draft's email belongs to another account", async () => {
      draftFindFirst.mockResolvedValue(draft);
      userFindFirst.mockResolvedValue({ id: "someone" });
      expect(await startSetupSignIn(PHONE)).toEqual({ mode: "email_taken" });
      expect(createUser).not.toHaveBeenCalled();
    });

    it("prepares an unconfirmed login so a new pro can get a code", async () => {
      draftFindFirst.mockResolvedValue(draft);
      expect(await startSetupSignIn(PHONE)).toEqual({
        mode: "new",
        businessName: "Avery's Junk Haulin' LLC",
      });
      expect(createUser).toHaveBeenCalledWith(
        expect.objectContaining({ phone: PHONE, phone_confirm: false }),
      );
    });
  });

  describe("finish", () => {
    it("leaves an existing Village account alone", async () => {
      userFindUnique.mockResolvedValue({ id: "auth-1" });
      expect(
        await finishSetupSignIn({ userId: "auth-1", phoneE164: PHONE, termsAccepted: true }),
      ).toEqual({ created: false });
      expect(userCreate).not.toHaveBeenCalled();
    });

    it("needs a draft and accepted terms", async () => {
      draftFindFirst.mockResolvedValue(null);
      await expect(
        finishSetupSignIn({ userId: "auth-1", phoneE164: PHONE, termsAccepted: true }),
      ).rejects.toMatchObject({ status: 404 });

      draftFindFirst.mockResolvedValue(draft);
      await expect(
        finishSetupSignIn({ userId: "auth-1", phoneE164: PHONE, termsAccepted: false }),
      ).rejects.toMatchObject({ status: 400 });
      expect(userCreate).not.toHaveBeenCalled();
    });

    it("creates the account and business from the draft and claims it", async () => {
      draftFindFirst.mockResolvedValue(draft);
      const result = await finishSetupSignIn({
        userId: "auth-1",
        phoneE164: PHONE,
        termsAccepted: true,
      });
      expect(result).toEqual({ created: true });
      expect(updateUserById).toHaveBeenCalledWith("auth-1", {
        email: "avery@example.com",
        email_confirm: true,
      });
      expect(userCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({
          id: "auth-1",
          email: "avery@example.com",
          phone: PHONE,
          firstName: "Avery",
          lastName: "Reyes",
          termsAcceptedAt: expect.any(Date),
        }),
      });
      expect(roleCreate).toHaveBeenCalledWith({ data: { userId: "auth-1", role: "provider" } });
      expect(profileCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: "auth-1",
          businessName: "Avery's Junk Haulin' LLC",
          slug: "averys-junk-haulin-llc",
          signupRank: 42,
        }),
        select: { id: true },
      });
      expect(draftUpdate).toHaveBeenCalledWith({
        where: { id: "draft-1" },
        data: { claimedAt: expect.any(Date), claimedByUserId: "auth-1" },
      });
      expect(applyBusinessSetup).toHaveBeenCalledWith(
        "profile-1",
        expect.objectContaining({ serviceAreaZips: ["11211"], phone: PHONE }),
      );
      expect(stampProviderProfileClaim).toHaveBeenCalledWith("auth-1", "profile-1");
      expect(emitProviderOnboardedIfNeeded).toHaveBeenCalled();
    });
  });
});
