import "server-only";

import type { Locale } from "@/records/lib/i18n/locales";
import { OWNER_LOCALE_METADATA_KEY } from "@/records/lib/i18n/owner-locale";
import { TERMS_VERSION } from "@/records/lib/legal/terms-version";
import { prisma } from "@/records/lib/prisma";
import { trackServerEvent } from "@/records/lib/posthog/track";
import { getSupabaseAdminClient } from "@/records/lib/supabase/admin";
import {
  claimLinkExpiry,
  hashClaimToken,
  isWellFormedClaimToken,
  newClaimToken,
} from "@/records/lib/owner-claim/token";

// Claim links for accounts an admin set up. Opening the link and choosing a
// password signs the owner in. The link is the proof: it was sent to the
// owner directly, so there is no texted code.

export class OwnerClaimError extends Error {
  constructor(
    message: string,
    readonly code:
      | "not_found"
      | "already_signed_in"
      | "gone"
      | "failed"
      | "rate_limited"
      | "wrong_phone",
    readonly status: 404 | 409 | 410 | 422 | 429 | 500,
  ) {
    super(message);
  }
}

export interface IssuedClaim {
  token: string;
  expiresAt: Date;
}

/** Creates a new claim link for this account. Older open links stop working. */
export async function issueOwnerClaim(input: {
  userId: string;
  providerProfileId: string;
  createdByUserId: string;
  now?: Date;
}): Promise<IssuedClaim> {
  const now = input.now ?? new Date();
  const { token, tokenHash } = newClaimToken();
  const expiresAt = claimLinkExpiry(now);
  await prisma.$transaction(async (tx) => {
    // One live link per account, so a link sent earlier can't be used later.
    await tx.ownerClaimToken.updateMany({
      where: { userId: input.userId, claimedAt: null, expiresAt: { gt: now } },
      data: { expiresAt: now },
    });
    await tx.ownerClaimToken.create({
      data: {
        tokenHash,
        userId: input.userId,
        providerProfileId: input.providerProfileId,
        createdByUserId: input.createdByUserId,
        expiresAt,
      },
    });
  });
  return { token, expiresAt };
}

/**
 * A fresh link for an account that exists already, found by its page slug.
 * Only for owners who have never signed in: a link for someone who already
 * uses their account would let whoever holds it set a new password.
 */
export async function issueClaimForSlug(input: {
  slug: string;
  createdByUserId: string;
}): Promise<IssuedClaim & { userId: string; providerProfileId: string; businessName: string }> {
  const profile = await prisma.providerProfile.findUnique({
    where: { slug: input.slug },
    select: { id: true, userId: true, businessName: true },
  });
  if (!profile) throw new OwnerClaimError("No business with that page address.", "not_found", 404);

  await assertNeverSignedIn(profile.userId);

  const issued = await issueOwnerClaim({
    userId: profile.userId,
    providerProfileId: profile.id,
    createdByUserId: input.createdByUserId,
  });
  return {
    ...issued,
    userId: profile.userId,
    providerProfileId: profile.id,
    businessName: profile.businessName ?? "",
  };
}

/** Throws unless this login exists and has never been used to sign in. */
async function assertNeverSignedIn(userId: string): Promise<void> {
  const rows = await prisma.$queryRaw<Array<{ last_sign_in_at: Date | null }>>`
    SELECT last_sign_in_at FROM auth.users WHERE id = ${userId}::uuid LIMIT 1
  `;
  const login = rows[0];
  if (!login) {
    throw new OwnerClaimError("That account has no login.", "not_found", 404);
  }
  if (login.last_sign_in_at) {
    throw new OwnerClaimError(
      "This owner already signs in. Ask them to log in with their number instead.",
      "already_signed_in",
      409,
    );
  }
}

/** Same US number in any format (+1 or not, punctuation or not). */
function samePhone(a: string, b: string): boolean {
  const last10 = (v: string) => v.replace(/\D/g, "").slice(-10);
  return last10(a).length === 10 && last10(a) === last10(b);
}

/** Vinny may resend a claim link this many times a day per account. */
export const VINNY_CLAIM_LINKS_PER_DAY = 3;

/**
 * A fresh claim link Vinny texts to the owner's own number, for an account an
 * admin set up that the owner has never signed in to. Earlier links stop
 * working. Self-signup accounts never had a link, so they get none here.
 */
export async function issueClaimForOwner(input: {
  providerProfileId: string;
  /** The number the link will be texted to. Checked before a link is made. */
  expectedPhoneE164?: string;
  now?: Date;
}): Promise<IssuedClaim & { slug: string | null; phoneE164: string }> {
  const now = input.now ?? new Date();
  const profile = await prisma.providerProfile.findUnique({
    where: { id: input.providerProfileId },
    select: { id: true, userId: true, slug: true, user: { select: { phone: true } } },
  });
  if (!profile?.user) throw new OwnerClaimError("No business with that id.", "not_found", 404);
  // Refuse before minting: a new link turns off the old one, so a link that
  // can't be sent must never be made.
  if (input.expectedPhoneE164 && !samePhone(input.expectedPhoneE164, profile.user.phone)) {
    throw new OwnerClaimError("That number is not the one on the account.", "wrong_phone", 422);
  }

  const earlier = await prisma.ownerClaimToken.findMany({
    where: { providerProfileId: profile.id },
    select: { createdByUserId: true, createdAt: true, claimedAt: true },
    orderBy: { createdAt: "asc" },
  });
  if (earlier.length === 0) {
    throw new OwnerClaimError("This account was not set up for an owner.", "not_found", 404);
  }
  if (earlier.some((t) => t.claimedAt)) {
    throw new OwnerClaimError(
      "This owner already claimed the account. Ask them to log in with their number instead.",
      "already_signed_in",
      409,
    );
  }
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  if (earlier.filter((t) => t.createdAt > dayAgo).length >= VINNY_CLAIM_LINKS_PER_DAY) {
    throw new OwnerClaimError(
      "A few links went out today already. Use the newest one, or try again tomorrow.",
      "rate_limited",
      429,
    );
  }
  await assertNeverSignedIn(profile.userId);

  const issued = await issueOwnerClaim({
    userId: profile.userId,
    providerProfileId: profile.id,
    // Keeps the admin who made the account on every link for it.
    createdByUserId: earlier[0]!.createdByUserId,
    now,
  });
  return { ...issued, slug: profile.slug, phoneE164: profile.user.phone };
}

export interface OwnerClaimView {
  id: string;
  userId: string;
  providerProfileId: string;
  businessName: string;
  slug: string | null;
  firstName: string;
  phoneE164: string;
}

/** The open claim behind this token, or null when it is unknown, used or expired. */
export async function loadOwnerClaim(
  token: string,
  now: Date = new Date(),
): Promise<OwnerClaimView | null> {
  if (!isWellFormedClaimToken(token)) return null;
  const row = await prisma.ownerClaimToken.findUnique({
    where: { tokenHash: hashClaimToken(token) },
    select: {
      id: true,
      userId: true,
      providerProfileId: true,
      expiresAt: true,
      claimedAt: true,
      providerProfile: { select: { businessName: true, slug: true } },
    },
  });
  if (!row || row.claimedAt || row.expiresAt <= now) return null;

  const user = await prisma.user.findUnique({
    where: { id: row.userId },
    select: { firstName: true, phone: true },
  });
  if (!user) return null;

  return {
    id: row.id,
    userId: row.userId,
    providerProfileId: row.providerProfileId,
    businessName: row.providerProfile.businessName ?? "",
    slug: row.providerProfile.slug,
    firstName: user.firstName,
    phoneE164: user.phone,
  };
}

/**
 * Sets the owner's password and marks the link used. Returns the phone the
 * browser signs in with right after. The link is marked first, so two taps
 * at once can't both set a password.
 */
export async function completeOwnerClaim(input: {
  token: string;
  password: string;
  /** Saved as the owner's app language, so later logins open in it. */
  locale?: Locale;
  now?: Date;
}): Promise<{ phoneE164: string; providerProfileId: string }> {
  const now = input.now ?? new Date();
  const claim = await loadOwnerClaim(input.token, now);
  if (!claim) {
    throw new OwnerClaimError("This link has expired or was already used.", "gone", 410);
  }

  const marked = await prisma.ownerClaimToken.updateMany({
    where: { id: claim.id, claimedAt: null, expiresAt: { gt: now } },
    data: { claimedAt: now },
  });
  if (marked.count === 0) {
    throw new OwnerClaimError("This link has expired or was already used.", "gone", 410);
  }

  const admin = getSupabaseAdminClient();
  // user_metadata merges, so this keeps the keys set at account creation.
  const { error } = await admin.auth.admin.updateUserById(claim.userId, {
    password: input.password,
    ...(input.locale ? { user_metadata: { [OWNER_LOCALE_METADATA_KEY]: input.locale } } : {}),
  });
  if (error) {
    // Give the link back so the owner can try again.
    await prisma.ownerClaimToken.update({ where: { id: claim.id }, data: { claimedAt: null } });
    console.error("[owner-claim] could not set password", error.message);
    throw new OwnerClaimError("Could not finish. Please try again.", "failed", 500);
  }

  await prisma.user.update({
    where: { id: claim.userId },
    data: { termsAcceptedAt: now, termsVersion: TERMS_VERSION },
  });

  await trackServerEvent({
    distinctId: claim.userId,
    event: "owner_account_claimed",
    providerProfileId: claim.providerProfileId,
    properties: { business_name: claim.businessName },
  });

  return { phoneE164: claim.phoneE164, providerProfileId: claim.providerProfileId };
}
