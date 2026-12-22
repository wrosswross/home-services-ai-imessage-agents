import { Prisma } from "@prisma/client";

import { dmConversationSid } from "@/lib/channels/conversation-sid";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { prisma } from "@/lib/prisma";

type EnsureProviderThreadInput = {
  tenantId: string;
  providerActorId: string;
  providerPhoneE164?: string | null;
};

async function ensureProviderParticipant(
  conversationId: string,
  providerActorId: string,
  providerPhoneE164?: string | null,
): Promise<void> {
  const participant = await prisma.conversationParticipant.findFirst({
    where: {
      conversationId,
      actorId: providerActorId,
    },
  });
  if (participant) {
    if (participant.removedAt) {
      await prisma.conversationParticipant.update({
        where: { id: participant.id },
        data: {
          removedAt: null,
          phoneE164: providerPhoneE164 ?? participant.phoneE164,
        },
      });
    }
    return;
  }

  await prisma.conversationParticipant.create({
    data: {
      conversationId,
      actorId: providerActorId,
      role: "provider",
      phoneE164: providerPhoneE164 ?? null,
    },
  });
}

async function createProviderThread(
  tenantId: string,
  providerActorId: string,
  blooioSid: string,
  providerPhoneE164?: string | null,
): Promise<string> {
  const conversation = await prisma.conversation.create({
    data: {
      tenantId,
      mode: "provider_dm",
      channels: ["sms"],
      primaryChannel: "sms",
      blooioSid,
      active: true,
    },
    select: { id: true },
  });

  await prisma.conversationParticipant.create({
    data: {
      conversationId: conversation.id,
      actorId: providerActorId,
      role: "provider",
      phoneE164: providerPhoneE164 ?? null,
    },
  });

  return conversation.id;
}

/**
 * Ensure an active provider_dm conversation exists for delegate and optional SMS notify.
 *
 * Prefer the canonical Blooio SID ("<providerPhone>_<villageNumber>") so inbound
 * replies land in the same thread. Fall back to the synthetic SID when phone or
 * village number is unavailable.
 */
export async function ensureProviderThread(
  input: EnsureProviderThreadInput,
): Promise<string> {
  const existing = await prisma.conversation.findFirst({
    where: {
      tenantId: input.tenantId,
      mode: "provider_dm",
      active: true,
      participants: {
        some: {
          actorId: input.providerActorId,
          removedAt: null,
        },
      },
    },
    orderBy: { updatedAt: "desc" },
    select: { id: true },
  });

  if (existing) return existing.id;

  const syntheticSid = `provider-dm:${input.tenantId}:${input.providerActorId}`;

  let preferredSid = syntheticSid;
  if (input.providerPhoneE164) {
    const villageNumber = await getSmsSenderAddress(input.tenantId);
    if (villageNumber) {
      preferredSid = dmConversationSid(input.providerPhoneE164, villageNumber);
    }
  }

  const bySid = await prisma.conversation.findUnique({
    where: { blooioSid: preferredSid },
    select: { id: true, active: true },
  });

  if (bySid?.active) {
    await ensureProviderParticipant(
      bySid.id,
      input.providerActorId,
      input.providerPhoneE164,
    );
    return bySid.id;
  }

  try {
    return await createProviderThread(
      input.tenantId,
      input.providerActorId,
      preferredSid,
      input.providerPhoneE164,
    );
  } catch (err) {
    if (
      !(
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      )
    ) {
      throw err;
    }

    // blooioSid is unique: reclaim if an active provider_dm for this tenant
    // already holds it; otherwise fall back to the synthetic SID.
    const holder = await prisma.conversation.findUnique({
      where: { blooioSid: preferredSid },
      select: { id: true, active: true, tenantId: true, mode: true },
    });

    if (
      holder?.active &&
      holder.tenantId === input.tenantId &&
      holder.mode === "provider_dm"
    ) {
      await ensureProviderParticipant(
        holder.id,
        input.providerActorId,
        input.providerPhoneE164,
      );
      return holder.id;
    }

    if (preferredSid === syntheticSid) {
      throw err;
    }

    const bySynthetic = await prisma.conversation.findUnique({
      where: { blooioSid: syntheticSid },
      select: { id: true, active: true },
    });

    if (bySynthetic?.active) {
      await ensureProviderParticipant(
        bySynthetic.id,
        input.providerActorId,
        input.providerPhoneE164,
      );
      return bySynthetic.id;
    }

    return createProviderThread(
      input.tenantId,
      input.providerActorId,
      syntheticSid,
      input.providerPhoneE164,
    );
  }
}
