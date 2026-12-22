import { prisma } from "@/records/lib/prisma";
import type { ProviderProfile } from "@/records/db/client";
import { getAuthClaims, requireProviderProfileId } from "@/records/lib/auth/claims";

interface ProfileResult {
  error: string | null;
  status: 200 | 401 | 403 | 404;
  profile: ProviderProfile | null;
  userId: string | null;
}

export async function resolveProviderProfile(
  targetProfileId?: string | null,
): Promise<ProfileResult> {
  const auth = await getAuthClaims();
  if (!auth) {
    return { error: "Not authenticated", status: 401, profile: null, userId: null };
  }

  let ownProfileId: string;
  try {
    ownProfileId = await requireProviderProfileId(auth.userId, auth.claims);
  } catch {
    return {
      error: "Provider profile not found",
      status: 404,
      profile: null,
      userId: auth.userId,
    };
  }

  const ownProfile = await prisma.providerProfile.findUnique({
    where: { id: ownProfileId },
  });

  if (!targetProfileId) {
    if (!ownProfile) {
      return {
        error: "Provider profile not found",
        status: 404,
        profile: null,
        userId: auth.userId,
      };
    }
    return { error: null, status: 200, profile: ownProfile, userId: auth.userId };
  }

  if (ownProfile?.id === targetProfileId) {
    return { error: null, status: 200, profile: ownProfile, userId: auth.userId };
  }

  if (ownProfile) {
    const cofounderLink = await prisma.businessCofounder.findFirst({
      where: {
        ownerProfileId: targetProfileId,
        cofounderProfileId: ownProfile.id,
        isActive: true,
      },
      include: { ownerProfile: true },
    });

    if (cofounderLink) {
      return {
        error: null,
        status: 200,
        profile: cofounderLink.ownerProfile,
        userId: auth.userId,
      };
    }
  }

  return { error: "Forbidden", status: 403, profile: null, userId: auth.userId };
}
