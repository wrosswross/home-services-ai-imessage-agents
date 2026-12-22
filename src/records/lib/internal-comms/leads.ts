// The reads and the status write behind Vinny's lead
// tools in the messaging side (ask about a lead, close it with Undo) and the quote
// nudges on days 3 and 7. Comms never writes public.provider_leads itself.

import { z } from "zod";

import {
  contractError,
  contractResult,
  firstIssue,
  type InternalTenant,
} from "@/records/lib/internal-comms/route";
import {
  findCommsLeads,
  listLeadsForFollowUp,
  type CommsLeadView,
} from "@/records/lib/provider-leads/comms-view";
import { DECLINE_REASONS, LEAD_OUTCOMES, OPEN_STAGES } from "@/records/lib/provider-leads/stage";
import { prisma } from "@/records/lib/prisma";
import { restoreLeadChange } from "@/records/lib/provider-leads/restore";
import { setLeadStatus } from "@/records/lib/provider-leads/status";
import type { RouteResult } from "@/records/lib/server/route-result";

const findSchema = z
  .object({
    leadId: z.string().uuid().optional(),
    customerId: z.string().uuid().optional(),
    phone: z.string().trim().min(7).max(40).optional(),
    name: z.string().trim().min(1).max(100).optional(),
    includeClosed: z.enum(["1", "0", "true", "false"]).optional(),
  })
  .refine((v) => Boolean(v.leadId || v.customerId || v.phone || v.name), {
    message: "Give a leadId, customerId, phone or name",
  });

/** GET /api/internal/comms/leads: up to 5 leads for a person, newest first. */
export async function findLeadsForTenant(
  tenant: InternalTenant,
  params: URLSearchParams,
): Promise<RouteResult<Record<string, unknown>>> {
  const raw = Object.fromEntries(
    ["leadId", "customerId", "phone", "name", "includeClosed"]
      .map((key) => [key, params.get(key) ?? undefined] as const)
      .filter(([, value]) => value !== undefined && value !== ""),
  );
  const parsed = findSchema.safeParse(raw);
  if (!parsed.success) return contractError("invalid", firstIssue(parsed.error.issues), 400);
  const input = parsed.data;
  const leads = await findCommsLeads({
    providerProfileId: tenant.providerProfileId,
    leadId: input.leadId,
    customerId: input.customerId,
    phone: input.phone,
    name: input.name,
    includeClosed: input.includeClosed === "1" || input.includeClosed === "true",
  });
  return contractResult({ leads });
}

/** GET /api/internal/comms/leads/follow-ups: quoted leads that may be due a nudge. */
export async function listFollowUpLeadsForTenant(
  tenant: InternalTenant,
): Promise<RouteResult<Record<string, unknown>>> {
  const leads = await listLeadsForFollowUp({ providerProfileId: tenant.providerProfileId });
  return contractResult({ leads });
}

const statusSchema = z.object({
  status: z.enum([...OPEN_STAGES, ...LEAD_OUTCOMES]),
  reason: z.enum(DECLINE_REASONS).nullish(),
  note: z.string().trim().max(500).nullish(),
});

/** Everything Undo needs to put the lead back exactly as it was. */
function priorState(view: CommsLeadView | undefined, customerLeadOnly: boolean | null) {
  if (!view) return null;
  return {
    ...(customerLeadOnly === null ? {} : { customerLeadOnly }),
    status: view.status,
    outcomeReason: view.outcomeReason,
    outcomeNote: view.outcomeNote,
    byHand: view.byHand,
    outcomeAt: view.outcomeAt,
    stageAt: view.stageAt,
  };
}

/**
 * POST /api/internal/comms/leads/[id]/status: Vinny sets a lead's status
 * when the owner asks in chat. Returns what it was before, so chat can offer
 * Undo (which is this same call with the old status). Never messages anyone.
 */
export async function setLeadStatusForTenant(
  tenant: InternalTenant,
  leadId: string,
  body: unknown,
): Promise<RouteResult<Record<string, unknown>>> {
  const parsed = statusSchema.safeParse(body);
  if (!parsed.success) return contractError("invalid", firstIssue(parsed.error.issues), 400);
  const input = parsed.data;

  const [before] = await findCommsLeads({
    providerProfileId: tenant.providerProfileId,
    leadId,
  });
  if (!before) return contractError("not_found", "Lead not found", 404);
  // A booked mark clears it; Undo needs the value from before.
  const customer = await prisma.customer.findFirst({
    where: { id: before.customerId, providerProfileId: tenant.providerProfileId },
    select: { leadOnly: true },
  });

  const at = new Date();
  const result = await setLeadStatus({
    providerProfileId: tenant.providerProfileId,
    leadId,
    at,
    status: input.status,
    by: "vinny",
    byUserId: tenant.userId,
    reason: input.status === "declined" ? (input.reason ?? null) : null,
    note: input.status === "declined" ? (input.note ?? null) : null,
  });
  if (!result.ok) {
    if (result.code === "not_found") return contractError("not_found", result.error, 404);
    if (result.code === "another_open") {
      return contractError("invalid", result.error, 409, { reason: "another_open" });
    }
    return contractError("invalid", result.error, 400);
  }

  // The event this change wrote: Undo names it, so it takes back this change only.
  const change = await prisma.providerLeadEvent.findFirst({
    where: {
      providerProfileId: tenant.providerProfileId,
      leadId,
      actor: "vinny",
      at,
      kind: { in: ["stage_mark", "outcome_set"] },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, at: true },
  });
  const [after] = await findCommsLeads({ providerProfileId: tenant.providerProfileId, leadId });
  return contractResult({
    before: priorState(before, customer ? customer.leadOnly : null),
    lead: after ?? null,
    change: change ? { id: change.id, at: change.at.toISOString() } : null,
  });
}

const restoreSchema = z.object({
  changeId: z.string().uuid(),
  expectedStatus: z.enum([...OPEN_STAGES, ...LEAD_OUTCOMES]),
  prior: z.object({
    status: z.enum([...OPEN_STAGES, ...LEAD_OUTCOMES]),
    outcomeReason: z.enum(DECLINE_REASONS).nullable(),
    outcomeNote: z.string().max(500).nullable(),
    byHand: z.boolean(),
    outcomeAt: z.string().datetime().nullable(),
    customerLeadOnly: z.boolean().optional(),
  }),
});

/**
 * POST /api/internal/comms/leads/[id]/restore: Undo one status change Vinny
 * made, back to the exact state before it. Refuses (409 state_changed) if the
 * lead moved on since, so a booking is never undone. Never messages anyone.
 */
export async function restoreLeadForTenant(
  tenant: InternalTenant,
  leadId: string,
  body: unknown,
): Promise<RouteResult<Record<string, unknown>>> {
  const parsed = restoreSchema.safeParse(body);
  if (!parsed.success) return contractError("invalid", firstIssue(parsed.error.issues), 400);
  const result = await restoreLeadChange({
    providerProfileId: tenant.providerProfileId,
    leadId,
    changeId: parsed.data.changeId,
    expectedStatus: parsed.data.expectedStatus,
    prior: parsed.data.prior,
  });
  if (!result.ok) {
    if (result.code === "not_found") return contractError("not_found", result.error, 404);
    return contractError("invalid", result.error, 409, {
      reason: result.code,
      currentStatus: result.currentStatus ?? null,
    });
  }
  const [lead] = await findCommsLeads({ providerProfileId: tenant.providerProfileId, leadId });
  return contractResult({ lead: lead ?? null });
}
