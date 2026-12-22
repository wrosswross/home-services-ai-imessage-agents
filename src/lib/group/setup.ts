// Group setup wizard.
//
// When a new group chat arrives with unknown participants (phones with no actor
// record), Village cannot auto-detect whether it's a crew group or a customer
// group. This module manages the one-time setup conversation:
//
//   1. isGroupSetupNeeded(): checks if any participant has no actor record.
//   2. beginGroupSetup(): stores participants and sends the setup question.
//   3. getGroupSetupState(): reads current setup state from collectedFacts.
//   4. handleGroupSetupAnswer(): parses "crew"/"customer", updates the DB,
//                                  registers participants, returns an ack message.
//
// State is stored in ConversationContext.collectedFacts:
//   __group_setup_state:        "awaiting_answer" | "done" | null
//   __group_setup_participants: Array<{ phone: string; name: string | null }>

import { prisma } from "@/lib/prisma";
import type { Ctx } from "@/lib/resolver";
import type { AgentLoopResult } from "@/agents/shared/run-loop";

// ─── Types ────────────────────────────────────────────────────────────────────

export type SetupParticipant = { phone: string; name: string | null };

export type GroupSetupState = "awaiting_answer" | "done" | null;

const SETUP_STATE_KEY = "__group_setup_state";
const SETUP_PARTICIPANTS_KEY = "__group_setup_participants";

// ─── State helpers ────────────────────────────────────────────────────────────

export async function getGroupSetupState(
  conversationId: string,
): Promise<GroupSetupState> {
  const ctx = await prisma.conversationContext.findUnique({
    where: { conversationId },
    select: { collectedFacts: true },
  });
  const facts = (ctx?.collectedFacts ?? {}) as Record<string, unknown>;
  // Village-originated groups already know the topology.
  if (facts.__village_created_group === true) return "done";
  const state = facts[SETUP_STATE_KEY];
  if (state === "awaiting_answer" || state === "done") return state;
  return null;
}

async function writeSetupFacts(
  conversationId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const existing = await prisma.conversationContext.findUnique({
    where: { conversationId },
    select: { collectedFacts: true },
  });
  const facts = ((existing?.collectedFacts ?? {}) as Record<string, unknown>);
  const updated = { ...facts, ...patch };

  if (existing) {
    await prisma.conversationContext.update({
      where: { conversationId },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      data: { collectedFacts: updated as any },
    });
  } else {
    await prisma.conversationContext.create({
      data: {
        conversationId,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        collectedFacts: updated as any,
        pendingAsks: [],
      },
    });
  }
}

// ─── Detection ────────────────────────────────────────────────────────────────

/**
 * Returns true when any participant (excluding Village's own number) has no
 * actor record: meaning we can't auto-detect the group type.
 */
export async function isGroupSetupNeeded(
  participants: Array<{ identifier?: string; name?: string | null }>,
  villagePhone: string,
): Promise<boolean> {
  const otherPhones = participants
    .map((p) => p.identifier?.trim())
    .filter((id): id is string => Boolean(id) && id !== villagePhone);

  for (const phone of otherPhones) {
    const actor = await prisma.actor.findUnique({
      where: { phoneE164: phone },
      select: { id: true },
    });
    if (!actor) return true; // at least one unknown → ask
  }
  return false;
}

// ─── Setup start ──────────────────────────────────────────────────────────────

/**
 * Store participants and transition state to "awaiting_answer".
 * Called when isGroupSetupNeeded() returns true on the first group message.
 *
 * Excludes Village's own number and any participant whose phone already belongs
 * to a provider actor: the provider owns the group and should not be registered
 * as crew or homeowner by the setup wizard.
 */
export async function beginGroupSetup(
  conversationId: string,
  participants: Array<{ identifier?: string; name?: string | null }>,
  villagePhone: string,
): Promise<void> {
  const storedParticipants: SetupParticipant[] = [];

  for (const p of participants) {
    const phone = p.identifier?.trim();
    if (!phone || phone === villagePhone) continue;

    // Skip participants who are already known providers; they own the group.
    const existing = await prisma.actor.findUnique({
      where: { phoneE164: phone },
      select: { kind: true },
    });
    if (existing?.kind === "provider") continue;

    storedParticipants.push({ phone, name: p.name?.trim() || null });
  }

  await writeSetupFacts(conversationId, {
    [SETUP_STATE_KEY]: "awaiting_answer",
    [SETUP_PARTICIPANTS_KEY]: storedParticipants,
  });
}

/**
 * Mark setup complete when auto-detection resolved the mode without needing
 * to ask: avoids re-checking on every subsequent message.
 */
export async function markGroupSetupDone(conversationId: string): Promise<void> {
  await writeSetupFacts(conversationId, { [SETUP_STATE_KEY]: "done" });
}

// ─── Answer handling ─────────────────────────────────────────────────────────

const CREW_PATTERN = /\bcrew\b|\bteam\b|\bemployee\b|\bstaff\b|\bworker/i;
const CUSTOMER_PATTERN = /\bcustomer\b|\bclient\b|\bhomeowner\b|\bowner\b|\bjob\b/i;

/**
 * Parse the provider's reply, update the conversation mode if "crew", register
 * participants in comms.*, and return an ack message.
 */
export async function handleGroupSetupAnswer(
  ctx: Ctx,
  body: string,
  participants: Array<{ identifier?: string; name?: string | null }>,
  villagePhone: string,
): Promise<AgentLoopResult> {
  const isCrew = CREW_PATTERN.test(body);
  const isCustomer = CUSTOMER_PATTERN.test(body);

  if (!isCrew && !isCustomer) {
    return {
      text: "Sorry, I didn't catch that. Are the people in this chat your crew members or a customer? Reply 'crew' or 'customer'.",
      toolCalls: [],
    };
  }

  // Load stored participants from when we first saw the group.
  const factCtx = await prisma.conversationContext.findUnique({
    where: { conversationId: ctx.conversationId },
    select: { collectedFacts: true },
  });
  const facts = (factCtx?.collectedFacts ?? {}) as Record<string, unknown>;
  const stored = (facts[SETUP_PARTICIPANTS_KEY] as SetupParticipant[] | undefined) ?? [];

  // Also pick up any additional unknown participants from this message.
  const allPhones = new Set(stored.map((p) => p.phone));
  for (const p of participants) {
    if (p.identifier && p.identifier !== villagePhone && !allPhones.has(p.identifier)) {
      stored.push({ phone: p.identifier, name: p.name?.trim() || null });
      allPhones.add(p.identifier);
    }
  }

  const names = stored.map((p) => p.name ?? p.phone).join(", ");

  if (isCrew) {
    // Update the conversation mode to team_group.
    await prisma.conversation.update({
      where: { id: ctx.conversationId },
      data: { mode: "team_group" },
    });

    // Register each unknown participant as a crew member.
    for (const p of stored) {
      await upsertCrewActor(p.phone, p.name, ctx.tenantId, ctx.conversationId);
    }

    await writeSetupFacts(ctx.conversationId, { [SETUP_STATE_KEY]: "done" });

    return {
      text: `Got it, crew group. I've registered ${names} as crew for your account. They can text me here to update job status.`,
      toolCalls: [],
    };
  } else {
    // customer_group: conversation mode stays as-is.
    for (const p of stored) {
      await upsertHomeownerActor(p.phone, p.name, ctx.conversationId);
    }

    await writeSetupFacts(ctx.conversationId, { [SETUP_STATE_KEY]: "done" });

    const plural = stored.length > 1 ? "s" : "";
    return {
      text: `Got it, customer group. I've noted ${names} as your customer${plural}. I can help answer questions about the service in this thread.`,
      toolCalls: [],
    };
  }
}

// ─── Participant registration ─────────────────────────────────────────────────

async function upsertCrewActor(
  phone: string,
  name: string | null,
  tenantId: string,
  conversationId: string,
): Promise<void> {
  const [firstName, ...rest] = (name ?? "").split(" ");
  const lastName = rest.length > 0 ? rest.join(" ") : null;

  // Upsert the actor row.
  let actor = await prisma.actor.findUnique({
    where: { phoneE164: phone },
    select: { id: true, kind: true },
  });

  if (!actor) {
    actor = await prisma.actor.create({
      data: {
        kind: "crew",
        phoneE164: phone,
        tenantId,
        firstName: firstName || null,
        lastName,
        intakeVersion: 1,
      },
      select: { id: true, kind: true },
    });
  }

  // Never register a provider as crew; they own the tenant, not work for it.
  if (actor.kind === "provider") return;

  // Upsert crew_members row for this tenant.
  const existingMembership = await prisma.crewMember.findFirst({
    where: { actorId: actor.id, tenantId },
    select: { id: true },
  });

  if (!existingMembership) {
    await prisma.crewMember.create({
      data: { actorId: actor.id, tenantId, role: "crew", scopes: [] },
    });
  }

  // Add to conversation participants if not already there.
  await upsertConversationParticipant(conversationId, actor.id, "crew", phone);
}

async function upsertHomeownerActor(
  phone: string,
  name: string | null,
  conversationId: string,
): Promise<void> {
  const [firstName, ...rest] = (name ?? "").split(" ");
  const lastName = rest.length > 0 ? rest.join(" ") : null;

  let actor = await prisma.actor.findUnique({
    where: { phoneE164: phone },
    select: { id: true, kind: true },
  });

  if (!actor) {
    actor = await prisma.actor.create({
      data: {
        kind: "homeowner",
        phoneE164: phone,
        firstName: firstName || null,
        lastName,
        intakeVersion: 1,
      },
      select: { id: true, kind: true },
    });
  }

  // Never register a provider as a homeowner. They own the tenant, not live in it.
  if (actor.kind === "provider") {
    await upsertConversationParticipant(conversationId, actor.id, "provider", phone);
    return;
  }

  await upsertConversationParticipant(conversationId, actor.id, "homeowner", phone);
}

async function upsertConversationParticipant(
  conversationId: string,
  actorId: string,
  role: "crew" | "homeowner" | "provider",
  phone: string,
): Promise<void> {
  const existing = await prisma.conversationParticipant.findFirst({
    where: { conversationId, actorId, removedAt: null },
    select: { id: true },
  });
  if (!existing) {
    await prisma.conversationParticipant.create({
      data: { conversationId, actorId, role, phoneE164: phone },
    });
  }
}

