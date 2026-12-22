// Mirror a lead status change on the customer's thread (ConversationEvent
// spine) so Vinny's briefing knows it. On the shared number
// the customer's DM is a house-tenant thread linked to this business
// (docs/switchboard.md); the event goes on that thread's tenant.

import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import type { LeadView } from "@/lib/village/leads-client";

export async function mirrorLeadStatusChange(
  tenantId: string,
  lead: Pick<LeadView, "id" | "customerPhone" | "status">,
  summary: string,
  leadEvent: "status_set" | "status_undone",
): Promise<void> {
  try {
    const phone = lead.customerPhone ? tryNormalizePhone(lead.customerPhone) : null;
    if (!phone) return;
    const actor = await prisma.actor.findUnique({ where: { phoneE164: phone }, select: { id: true } });
    if (!actor) return;
    const conversation = await prisma.conversation.findFirst({
      where: {
        active: true,
        OR: [{ tenantId }, { linkedProviderProfileId: tenantId }],
        participants: { some: { actorId: actor.id, removedAt: null } },
      },
      orderBy: { updatedAt: "desc" },
      select: { id: true, tenantId: true },
    });
    if (!conversation) return;
    await prisma.conversationEvent.create({
      data: {
        tenantId: conversation.tenantId,
        conversationId: conversation.id,
        customerActorId: actor.id,
        kind: "status_change",
        summary,
        metadata: { leadId: lead.id, leadEvent, status: lead.status },
      },
    });
  } catch (err) {
    logger.warn("lead_status.mirror_failed", { err: err instanceof Error ? err.message : String(err) });
  }
}
