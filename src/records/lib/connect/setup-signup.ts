import "server-only";

import { prisma } from "@/records/lib/prisma";
import { getSupabaseAdminClient } from "@/records/lib/supabase/admin";
import { TERMS_VERSION } from "@/records/lib/legal/terms-version";
import { generateSlug, ensureUniqueSlug } from "@/records/lib/storefront/slug";
import { betaEnrollmentCreateData } from "@/records/lib/tier/beta";
import { allocateNextSignupRank, isExcludedFromSignupRank } from "@/records/lib/onboarding/signup-rank";
import { emitProviderOnboardedIfNeeded } from "@/records/lib/comms/emit-provider-onboarded";
import { trackServerEvent } from "@/records/lib/posthog/track";
import { identifyProviderGroup } from "@/records/lib/posthog/group";
import { stampProviderProfileClaim } from "@/records/lib/auth/claims";
import { applyBusinessSetup } from "@/records/lib/mcp/tools/save-business-setup";
import type { DraftAnswers } from "@/records/lib/mcp/tools/setup-draft";

// Sign-up inside the AI connect window. A pro who set up their business in an
// assistant (save_setup_draft) enters the same cell here, verifies the texted
// code, and gets their account created from that draft. Phones with an
// account just sign in.

export type StartResult =
  | { mode: "existing" }
  | { mode: "new"; businessName: string }
  | { mode: "none" }
  | { mode: "email_taken" };

export class SetupSignupError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 500,
  ) {
    super(message);
  }
}

/** The newest unclaimed, unexpired draft for this phone. */
export async function findOpenDraft(phoneE164: string) {
  return prisma.mcpSetupDraft.findFirst({
    where: { phoneE164, claimedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
  });
}

/** auth.users keeps phones as bare digits ("14045550101"). */
async function authUserIdForPhone(phoneE164: string): Promise<string | null> {
  const digits = phoneE164.replace(/\D/g, "");
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id::text AS id FROM auth.users WHERE phone = ${digits} LIMIT 1
  `;
  return rows[0]?.id ?? null;
}

async function emailTaken(email: string): Promise<boolean> {
  const appUser = await prisma.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
    select: { id: true },
  });
  if (appUser) return true;
  const authUser = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id::text AS id FROM auth.users
    WHERE email IS NOT NULL AND lower(email) = lower(${email})
    LIMIT 1
  `;
  return authUser.length > 0;
}

/**
 * Before the code is texted. Phones with a login just sign in. A phone with a
 * fresh draft gets an unconfirmed login so Supabase can text it a code; the
 * Village account itself is only created after that code verifies.
 */
export async function startSetupSignIn(phoneE164: string): Promise<StartResult> {
  if (await authUserIdForPhone(phoneE164)) return { mode: "existing" };

  const draft = await findOpenDraft(phoneE164);
  if (!draft) return { mode: "none" };
  if (await emailTaken(draft.email)) return { mode: "email_taken" };

  const admin = getSupabaseAdminClient();
  const { error } = await admin.auth.admin.createUser({
    phone: phoneE164,
    phone_confirm: false,
    user_metadata: {
      first_name: draft.firstName,
      last_name: draft.lastName,
      phone: phoneE164,
      role: "provider",
      source: "ai_connector_setup",
    },
  });
  if (error) {
    // A concurrent start may have just created it; that login works the same.
    if (await authUserIdForPhone(phoneE164)) return { mode: "existing" };
    console.error("[connect] could not create login for setup draft", error.message);
    throw new SetupSignupError("Could not start sign-up. Please try again.", 500);
  }
  return { mode: "new", businessName: draft.businessName };
}

/** Whether this signed-in user still needs their Village account created. */
export async function needsAccount(userId: string): Promise<boolean> {
  const existing = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  return !existing;
}

/**
 * After the code verified. Creates the Village account and business profile
 * from the phone's draft, then fills services, area and hours. Safe to call
 * again: an existing account is left alone.
 */
export async function finishSetupSignIn(input: {
  userId: string;
  phoneE164: string;
  termsAccepted: boolean;
}): Promise<{ created: boolean }> {
  const { userId, phoneE164 } = input;
  if (!(await needsAccount(userId))) return { created: false };

  const draft = await findOpenDraft(phoneE164);
  if (!draft) {
    throw new SetupSignupError(
      "We couldn't find your business setup. Ask your assistant to set up Village again, then come back here.",
      404,
    );
  }
  if (!input.termsAccepted) {
    throw new SetupSignupError("Please agree to the Terms and Privacy Policy to continue.", 400);
  }
  if (await emailTaken(draft.email)) {
    throw new SetupSignupError(
      "That email already has a Village account. Sign in with the phone on that account instead.",
      409,
    );
  }

  const admin = getSupabaseAdminClient();
  const { error: emailError } = await admin.auth.admin.updateUserById(userId, {
    email: draft.email,
    email_confirm: true,
  });
  if (emailError) {
    console.error("[connect] could not set login email", emailError.message);
    throw new SetupSignupError("Could not finish creating your account. Please try again.", 500);
  }

  const slug = await ensureUniqueSlug(generateSlug(draft.businessName) || "provider", async (c) =>
    Boolean(await prisma.providerProfile.findUnique({ where: { slug: c }, select: { id: true } })),
  );

  const profileId = await prisma.$transaction(async (tx) => {
    await tx.user.create({
      data: {
        id: userId,
        email: draft.email,
        phone: phoneE164,
        firstName: draft.firstName,
        lastName: draft.lastName,
        authProvider: "email",
        termsAcceptedAt: new Date(),
        termsVersion: TERMS_VERSION,
      },
    });
    await tx.userRole.create({ data: { userId, role: "provider" } });
    const signupRank = isExcludedFromSignupRank(draft.email)
      ? undefined
      : await allocateNextSignupRank(tx);
    const profile = await tx.providerProfile.create({
      data: {
        userId,
        businessName: draft.businessName,
        externalPhone: phoneE164,
        slug,
        ...betaEnrollmentCreateData(),
        ...(signupRank != null ? { signupRank } : {}),
      },
      select: { id: true },
    });
    await tx.mcpSetupDraft.update({
      where: { id: draft.id },
      data: { claimedAt: new Date(), claimedByUserId: userId },
    });
    return profile.id;
  });

  // The account exists now; setup details and side effects must not undo it.
  const answers = draft.answers as unknown as DraftAnswers;
  try {
    await applyBusinessSetup(profileId, { ...answers, phone: phoneE164 });
  } catch (err) {
    console.error("[connect] could not apply setup draft", err);
  }

  const stamp = await stampProviderProfileClaim(userId, profileId);
  if (!stamp.ok) console.warn("[connect] could not stamp provider_profile_id claim", stamp.error);

  await emitProviderOnboardedIfNeeded({
    providerProfileId: profileId,
    slug,
    businessName: draft.businessName,
    ownerUserId: userId,
    ownerFirstName: draft.firstName,
    ownerLastName: draft.lastName,
    ownerEmail: draft.email,
    ownerPhone: phoneE164,
  });
  await identifyProviderGroup({
    providerProfileId: profileId,
    properties: { business_name: draft.businessName, name: draft.businessName },
  });
  await trackServerEvent({
    distinctId: userId,
    event: "provider_onboarded",
    providerProfileId: profileId,
    properties: { business_name: draft.businessName, source: "ai_connector_setup" },
  });

  return { created: true };
}
