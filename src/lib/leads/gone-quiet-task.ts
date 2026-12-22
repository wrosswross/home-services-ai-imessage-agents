// The lead_gone_quiet Needs You item ("Lead went quiet. Chris Patel, $650 roof
// wash. No reply in 9 days. I nudged
// twice. Mark him unresponsive?" with Mark unresponsive, Keep trying, Call).
//
// Vinny asks once per quote and never marks the lead himself. The owner
// answers in chat or from Needs You; set_lead_status resolves the item.
// sweep-open-loops leaves these out of its owner text digest: the item is a
// decision for when the owner next looks, not something to text about.


import { createInboxTask } from "@/lib/inbox/create-inbox-task";
import { formatCents } from "@/lib/provider/open-invoices";
import { prisma } from "@/lib/prisma";
import type { LeadView } from "@/lib/village/leads-client";

export const LEAD_GONE_QUIET_KIND = "lead_gone_quiet" as const;

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name.trim();

/** "Chris Patel, $650 roof soft wash" */
export function goneQuietSubject(lead: Pick<LeadView, "customerName" | "valueCents" | "serviceSummary" | "quote">): string {
  const amount = lead.quote?.totalCents ?? lead.valueCents;
  const what = (lead.serviceSummary ?? lead.quote?.services[0] ?? "").trim().toLowerCase();
  const detail = [amount ? formatCents(amount) : null, what || null].filter(Boolean).join(" ");
  return detail ? `${lead.customerName}, ${detail}` : lead.customerName;
}

/** Worded from the nudges that actually went out. */
export function goneQuietPreview(
  lead: Pick<LeadView, "customerName" | "valueCents" | "serviceSummary" | "quote">,
  quietDays: number,
  nudges: number,
): string {
  const nudged = nudges >= 2 ? "I nudged twice." : "I nudged once.";
  return (
    `${goneQuietSubject(lead)}. No reply in ${quietDays} days. ${nudged} ` +
    `Mark ${firstName(lead.customerName)} unresponsive?`
  );
}

/** Raised already for this lead and quote, whatever the owner did with it. */
export async function hasGoneQuietTask(tenantId: string, leadId: string, quoteId: string): Promise<boolean> {
  const row = await prisma.inboxTask.findFirst({
    where: {
      tenantId,
      kind: LEAD_GONE_QUIET_KIND,
      AND: [
        { metadata: { path: ["leadId"], equals: leadId } },
        { metadata: { path: ["quoteId"], equals: quoteId } },
      ],
    },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  return row !== null;
}

export async function raiseGoneQuietTask(input: {
  tenantId: string;
  lead: LeadView;
  quietDays: number;
  nudges: number;
  conversationId: string;
  customerActorId: string | null;
}): Promise<{ ok: boolean; taskId?: string; reason?: string }> {
  const { lead } = input;
  const result = await createInboxTask({
    tenantId: input.tenantId,
    kind: LEAD_GONE_QUIET_KIND,
    title: "Lead went quiet",
    preview: goneQuietPreview(lead, input.quietDays, input.nudges),
    referencedConversationId: input.conversationId,
    subjectActorId: input.customerActorId,
    metadata: {
      leadId: lead.id,
      quoteId: lead.quote?.id ?? null,
      customerId: lead.customerId,
      customerName: lead.customerName,
      customerPhone: lead.customerPhone,
      quietDays: input.quietDays,
      nudges: input.nudges,
      choices: ["mark_unresponsive", "keep_trying", "call"],
    },
    conversationEventKind: "status_change",
  });
  return result.ok ? { ok: true, taskId: result.taskId } : { ok: false, reason: result.reason };
}

/** Close any open went-quiet item for this lead, once the owner has decided. */
export async function resolveGoneQuietTasks(tenantId: string, leadId: string): Promise<number> {
  const res = await prisma.inboxTask.updateMany({
    where: {
      tenantId,
      kind: LEAD_GONE_QUIET_KIND,
      status: { in: ["open", "processing"] },
      metadata: { path: ["leadId"], equals: leadId },
    },
    data: { status: "resolved", resolvedAt: new Date() },
  });
  return res.count;
}
