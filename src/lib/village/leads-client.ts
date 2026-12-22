// Signed comms -> Village calls for leads. Village owns
// public.provider_leads and works out each lead's stage, so comms reads leads
// and changes them only through these routes, never by writing the table.
//
//   POST /leads/text           a customer text or call comms handled
//   GET  /leads                a person's leads, for Vinny in chat
//   GET  /leads/follow-ups     open Quoted leads that may be due a text nudge
//   POST /leads/[id]/status    close a lead from chat, or set an open stage
//   POST /leads/[id]/restore   Undo one of those changes, exactly

import { createHash } from "node:crypto";

import { callRecords, type RecordsError, type RecordsOk } from "@/lib/village/records-client";

export const LEAD_OUTCOMES = ["declined", "unresponsive", "not_a_lead"] as const;
export const LEAD_OPEN_STAGES = ["new", "contacted", "quoted", "booked"] as const;
export const LEAD_DECLINE_REASONS = ["price", "competitor", "timing", "other"] as const;

export type LeadOutcome = (typeof LEAD_OUTCOMES)[number];
export type LeadOpenStage = (typeof LEAD_OPEN_STAGES)[number];
export type LeadStatus = LeadOpenStage | LeadOutcome;
export type LeadDeclineReason = (typeof LEAD_DECLINE_REASONS)[number];

export type LeadQuote = {
  id: string;
  status: string;
  totalCents: number;
  sentAt: string;
  viewedAt: string | null;
  services: string[];
};

export type LeadHistoryItem = {
  kind: string;
  actor: string | null;
  stage: string | null;
  outcome: string | null;
  outcomeReason: string | null;
  text: string | null;
  at: string;
};

/** One lead as Village works it out (src/lib/provider-leads/comms-view.ts there). */
export type LeadView = {
  id: string;
  customerId: string;
  customerName: string;
  customerPhone: string | null;
  source: string;
  sourceDetail: string | null;
  serviceSummary: string | null;
  valueCents: number | null;
  valueKind: string;
  createdAt: string;
  status: LeadStatus;
  stage: LeadOpenStage;
  stageAt: string;
  byHand: boolean;
  open: boolean;
  outcome: LeadOutcome | null;
  outcomeReason: LeadDeclineReason | null;
  outcomeNote: string | null;
  outcomeAt: string | null;
  bookedAt: string | null;
  quote: LeadQuote | null;
  lastCustomerAt: string | null;
  lastMove: { at: string; by: string; text: string | null } | null;
  history: LeadHistoryItem[];
};

/** The lead's state before a change: everything Undo needs to put it back. */
export type LeadPriorState = {
  status: LeadStatus;
  outcomeReason: LeadDeclineReason | null;
  outcomeNote: string | null;
  byHand: boolean;
  outcomeAt: string | null;
  /** The customer's lead-only flag before a booked mark; Undo restores it. */
  customerLeadOnly?: boolean;
};

export type LeadStatusBefore = LeadPriorState & { stageAt?: string | null };

/** The event a status change wrote in Village; Undo names it. */
export type LeadChange = { id: string; at: string };

const MAX_KEY = 100;

/** Village caps Idempotency-Key at 100 characters: hash a longer key, never cut it. */
export function fitIdempotencyKey(key: string): string {
  if (key.length <= MAX_KEY) return key;
  return `${key.slice(0, 40)}:h:${createHash("sha256").update(key).digest("hex").slice(0, 56)}`;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const STATUSES = new Set<string>([...LEAD_OPEN_STAGES, ...LEAD_OUTCOMES]);

/** Keep only well-formed leads; a lead Village sends in a newer shape is skipped, not guessed at. */
export function readLeadView(value: unknown): LeadView | null {
  if (!isObject(value)) return null;
  if (typeof value.id !== "string" || typeof value.customerId !== "string") return null;
  if (typeof value.customerName !== "string" || typeof value.status !== "string") return null;
  if (!STATUSES.has(value.status) || typeof value.open !== "boolean") return null;
  if (typeof value.createdAt !== "string") return null;
  return {
    ...(value as unknown as LeadView),
    history: Array.isArray(value.history) ? (value.history as LeadHistoryItem[]) : [],
    quote: isObject(value.quote) && typeof value.quote.sentAt === "string" ? (value.quote as unknown as LeadQuote) : null,
  };
}

function readLeads(body: Record<string, unknown>): LeadView[] {
  if (!Array.isArray(body.leads)) return [];
  return body.leads.map(readLeadView).filter((lead): lead is LeadView => lead !== null);
}

export type LeadTextInput = {
  phone: string;
  direction: "inbound" | "outbound";
  channel?: "text" | "call";
  by?: "owner" | "vinny";
  name?: string | null;
  text?: string | null;
  at?: string;
};

export type LeadTextResult =
  | { action: "created" | "recorded" | "reopened"; leadId: string }
  | { action: "ignored"; reason: string };

/** Tell Village about a customer text: starts a lead, moves it to Contacted, or reopens Unresponsive. */
export async function recordLeadText(
  tenantId: string,
  input: LeadTextInput,
  idempotencyKey: string,
): Promise<RecordsOk<{ result: LeadTextResult }> | RecordsError> {
  const res = await callRecords({
    tenantId,
    method: "POST",
    path: "/leads/text",
    body: {
      phone: input.phone,
      direction: input.direction,
      channel: input.channel ?? "text",
      ...(input.by ? { by: input.by } : {}),
      ...(input.name ? { name: input.name.slice(0, 100) } : {}),
      ...(input.text ? { text: input.text.slice(0, 2000) } : {}),
      ...(input.at ? { at: input.at } : {}),
    },
    idempotencyKey: fitIdempotencyKey(idempotencyKey),
  });
  if (!res.ok) return res;
  const action = res.body.action;
  const result: LeadTextResult =
    action === "ignored"
      ? { action: "ignored", reason: String(res.body.reason ?? "") }
      : { action: action as "created" | "recorded" | "reopened", leadId: String(res.body.leadId ?? "") };
  return { ...res, result };
}

export type FindLeadsInput = {
  leadId?: string;
  customerId?: string;
  phone?: string;
  name?: string;
  includeClosed?: boolean;
};

/** A person's leads, newest first (up to 5). */
export async function findLeads(
  tenantId: string,
  input: FindLeadsInput,
): Promise<RecordsOk<{ leads: LeadView[] }> | RecordsError> {
  const params = new URLSearchParams();
  if (input.leadId) params.set("leadId", input.leadId);
  if (input.customerId) params.set("customerId", input.customerId);
  if (input.phone) params.set("phone", input.phone);
  if (input.name) params.set("name", input.name);
  if (input.includeClosed) params.set("includeClosed", "1");
  const res = await callRecords({ tenantId, method: "GET", path: `/leads?${params.toString()}` });
  if (!res.ok) return res;
  return { ...res, leads: readLeads(res.body) };
}

/** Open Quoted leads whose quote went out 3 to 30 days ago. */
export async function listFollowUpLeads(
  tenantId: string,
): Promise<RecordsOk<{ leads: LeadView[] }> | RecordsError> {
  const res = await callRecords({ tenantId, method: "GET", path: "/leads/follow-ups" });
  if (!res.ok) return res;
  return { ...res, leads: readLeads(res.body) };
}

/** Set a lead's status as Vinny. Returns the prior state and the change, for Undo. Never messages anyone. */
export async function setLeadStatus(
  tenantId: string,
  leadId: string,
  input: { status: LeadStatus; reason?: LeadDeclineReason | null; note?: string | null },
  idempotencyKey: string,
): Promise<
  RecordsOk<{ before: LeadStatusBefore | null; lead: LeadView | null; change: LeadChange | null }> | RecordsError
> {
  const res = await callRecords({
    tenantId,
    method: "POST",
    path: `/leads/${encodeURIComponent(leadId)}/status`,
    body: {
      status: input.status,
      ...(input.reason ? { reason: input.reason } : {}),
      ...(input.note ? { note: input.note.slice(0, 500) } : {}),
    },
    idempotencyKey: fitIdempotencyKey(idempotencyKey),
  });
  if (!res.ok) return res;
  const before =
    isObject(res.body.before) && typeof res.body.before.status === "string"
      ? (res.body.before as unknown as LeadStatusBefore)
      : null;
  const change =
    isObject(res.body.change) && typeof res.body.change.id === "string" && typeof res.body.change.at === "string"
      ? { id: res.body.change.id, at: res.body.change.at }
      : null;
  return { ...res, before, lead: readLeadView(res.body.lead), change };
}

/**
 * Undo one status change, back to the exact prior state. Village refuses
 * (409, body.reason "state_changed" with currentStatus) if the lead moved on
 * since, so a booking is never undone.
 */
export async function restoreLead(
  tenantId: string,
  leadId: string,
  input: { changeId: string; expectedStatus: LeadStatus; prior: LeadPriorState },
  idempotencyKey: string,
): Promise<RecordsOk<{ lead: LeadView | null }> | RecordsError> {
  const res = await callRecords({
    tenantId,
    method: "POST",
    path: `/leads/${encodeURIComponent(leadId)}/restore`,
    body: {
      changeId: input.changeId,
      expectedStatus: input.expectedStatus,
      prior: {
        status: input.prior.status,
        outcomeReason: input.prior.outcomeReason ?? null,
        outcomeNote: input.prior.outcomeNote ?? null,
        byHand: input.prior.byHand,
        outcomeAt: input.prior.outcomeAt ?? null,
        ...(typeof input.prior.customerLeadOnly === "boolean"
          ? { customerLeadOnly: input.prior.customerLeadOnly }
          : {}),
      },
    },
    idempotencyKey: fitIdempotencyKey(idempotencyKey),
  });
  if (!res.ok) return res;
  return { ...res, lead: readLeadView(res.body.lead) };
}
