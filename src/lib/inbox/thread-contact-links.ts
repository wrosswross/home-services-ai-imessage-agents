import { formatActorDisplayName } from "@/lib/inbox/actor-display";
import { toInboxChannel } from "@/lib/inbox/format-thread-preview";
import { prisma } from "@/lib/prisma";
import { buildThreadParticipantContactLinks } from "@/lib/participant-contact-links";
import type { ParticipantContactLinks } from "@/lib/participant-contact-links";
import type { ParticipantRole } from "@prisma/client";

export async function getThreadParticipantContactLinks(
  tenantId: string,
  threadId: string,
): Promise<ParticipantContactLinks | null> {
  const conv = await prisma.conversation.findFirst({
    where: { id: threadId, tenantId },
    select: {
      id: true,
      mode: true,
      primaryChannel: true,
      subject: true,
      participants: {
        where: { removedAt: null },
        select: {
          role: true,
          email: true,
          phoneE164: true,
          actor: {
            select: {
              kind: true,
              firstName: true,
              lastName: true,
              phoneE164: true,
              email: true,
            },
          },
        },
      },
    },
  });

  if (!conv) return null;

  const contactRoles: ParticipantRole[] =
    conv.mode === "crew_dm" || conv.mode === "team_group" ? ["crew"] : ["homeowner"];

  const contactParticipant = conv.participants.find((p) =>
    contactRoles.includes(p.role),
  );
  if (!contactParticipant?.actor) return null;

  const contact = formatActorDisplayName(contactParticipant.actor);
  const channel = toInboxChannel(conv.primaryChannel);
  const participantPhone =
    contactParticipant.phoneE164 ??
    contactParticipant.actor.phoneE164 ??
    null;
  const participantEmail =
    contactParticipant.email ?? contactParticipant.actor.email ?? null;

  return buildThreadParticipantContactLinks({
    tenantId,
    channel,
    participantDisplayName: contact.displayName,
    participantFirstName: contactParticipant.actor.firstName,
    participantPhone,
    participantEmail,
    subject: conv.subject,
  });
}
