import { blooioChatIdFromStoredSid, blooioMarkAsRead } from "@/lib/channels/blooio/client";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { ensureProviderParticipantForRead } from "@/lib/inbox/ensure-provider-participant";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(req: Request, context: RouteContext) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const { id } = await context.params;

  const conv = await prisma.conversation.findFirst({
    where: { id, tenantId: auth.tenantId },
    select: {
      id: true,
      blooioSid: true,
      participants: {
        where: { removedAt: null },
        select: {
          role: true,
          phoneE164: true,
          actor: { select: { phoneE164: true } },
        },
      },
    },
  });

  if (!conv) {
    return Response.json({ error: "Thread not found" }, { status: 404 });
  }

  const now = new Date();
  await ensureProviderParticipantForRead({
    conversationId: conv.id,
    tenantId: auth.tenantId,
    lastReadAt: now,
  });

  const contact = conv.participants.find(
    (p) => p.role === "homeowner" || p.role === "crew" || p.role === "parent",
  );
  const chatId = blooioChatIdFromStoredSid(
    conv.blooioSid,
    contact?.phoneE164 ?? contact?.actor.phoneE164 ?? null,
  );
  const fromPhone = await getSmsSenderAddress(auth.tenantId);
  if (chatId && fromPhone) {
    await blooioMarkAsRead({ fromPhoneE164: fromPhone, chatId });
  }

  return Response.json({ ok: true, lastReadAt: now.toISOString() });
}
