import { prisma } from "@/records/lib/prisma";
import { tryNormalizePhoneStrict } from "@/records/lib/auth/phone";

export async function resolveCrewMemberForSender(input: {
  providerProfileId: string;
  senderPhoneE164: string;
}): Promise<{ id: string } | null> {
  const members = await prisma.crewMember.findMany({
    where: { providerProfileId: input.providerProfileId, isActive: true },
    select: { id: true, phone: true },
  });
  const wanted = tryNormalizePhoneStrict(input.senderPhoneE164);
  if (!wanted) return null;
  for (const member of members) {
    if (!member.phone) continue;
    const stored = tryNormalizePhoneStrict(member.phone);
    if (stored === wanted) return { id: member.id };
  }
  return null;
}
