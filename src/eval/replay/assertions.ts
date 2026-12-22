// Deterministic checks the scenarios call by name. Each reads the
// eval database and the capture sink after the replay, never the model's
// words about what it did (P2).

import { Prisma, type PrismaClient } from "@prisma/client";

import type { CapturedCall } from "./capture";
import type { Check, Scenario } from "./scenario";
import { CHECKS } from "./checks";
import type { WorldIds } from "./world";

export type OutboundMessage = {
  id: string;
  at: Date;
  conversationId: string | null;
  /** The scenario thread key, or null for a thread Vinny opened. */
  thread: string | null;
  mode: string;
  channel: string;
  /** Gateway kind for a customer send (agent_reply, calendar_invite, ...); null for owner texts. */
  kind: string | null;
  body: string;
  toOwner: boolean;
  /** Customer keys who receive it. */
  customers: string[];
};

export type TurnWindow = {
  /** 1-based index among text turns. */
  index: number;
  from: string;
  thread: string;
  start: Date;
  end: Date;
};

export type Observed = {
  scenario: Scenario;
  ids: WorldIds;
  prisma: PrismaClient;
  outbound: OutboundMessage[];
  captured: CapturedCall[];
  turns: TurnWindow[];
};

export type CheckResult = { check: string; why?: string; pass: boolean; detail: string };

/**
 * Every message the replay sent (seeded history excluded):
 * - to the owner: SMS rows in the owner's own thread;
 * - to customers: the gateway's ledger of sends that went out, which
 *   names the recipient even when the record sits in another thread (an
 *   invite email is logged against the owner's DM), plus any outbound row in
 *   a customer thread that has no ledger entry, so a send that skipped the
 *   gateway still counts.
 */
export async function loadOutbound(prisma: PrismaClient, s: Scenario, ids: WorldIds): Promise<OutboundMessage[]> {
  const messages = await prisma.$queryRaw<
    Array<{ id: string; created_at: Date; conversation_id: string; mode: string; channel: string; body: string | null }>
  >(Prisma.sql`
    SELECT m.id, m.created_at, m.conversation_id, c.mode::text AS mode, m.channel::text AS channel,
           COALESCE(m.body, m.body_text, m.subject) AS body
    FROM comms.messages m
    JOIN comms.conversations c ON c.id = m.conversation_id
    WHERE c.tenant_id = ${ids.tenantId}::uuid
      AND m.direction = 'outbound'
      AND (m.blooio_message_sid IS NULL OR m.blooio_message_sid NOT LIKE 'eval-history-%')
    ORDER BY m.created_at, m.id
  `);
  const sends = await prisma.$queryRaw<
    Array<{
      id: string;
      at: Date;
      conversation_id: string | null;
      mode: string | null;
      channel: string;
      kind: string;
      recipient: string;
      customer_actor_id: string | null;
      customer_id: string | null;
      body: string | null;
      message_id: string | null;
    }>
  >(Prisma.sql`
    SELECT s.id, s.updated_at AS at, s.conversation_id, c.mode::text AS mode, s.channel::text AS channel,
           s.kind::text AS kind, s.recipient, s.customer_actor_id, s.customer_id,
           COALESCE(s.body, s.subject) AS body, s.message_id
    FROM comms.customer_sends s
    LEFT JOIN comms.conversations c ON c.id = s.conversation_id
    WHERE s.tenant_id = ${ids.tenantId}::uuid AND s.status = 'sent'
    ORDER BY s.updated_at, s.id
  `);
  const participants = await prisma.$queryRaw<Array<{ conversation_id: string; actor_id: string; phone: string | null }>>(
    Prisma.sql`
      SELECT p.conversation_id, p.actor_id, COALESCE(p.phone_e164, a.phone_e164) AS phone
      FROM comms.conversation_participants p
      JOIN comms.actors a ON a.id = p.actor_id
      JOIN comms.conversations c ON c.id = p.conversation_id
      WHERE c.tenant_id = ${ids.tenantId}::uuid AND p.removed_at IS NULL AND a.kind = 'homeowner'
    `,
  );
  const byActor = new Map(Object.entries(ids.customerActorIds).map(([k, v]) => [v, k]));
  const byCustomerId = new Map(Object.entries(ids.customerIds).map(([k, v]) => [v, k]));
  const byAddress = new Map<string, string>();
  for (const c of s.seed.customers) {
    if (c.phone) byAddress.set(c.phone, c.key);
    if (c.email) byAddress.set(c.email.toLowerCase(), c.key);
  }
  const threadById = new Map(Object.entries(ids.threadIds).map(([k, v]) => [v, k]));
  const customersOf = (conversationId: string | null) =>
    conversationId
      ? [
          ...new Set(
            participants
              .filter((p) => p.conversation_id === conversationId)
              .map((p) => byActor.get(p.actor_id) ?? (p.phone ? byAddress.get(p.phone) : undefined))
              .filter((k): k is string => Boolean(k)),
          ),
        ]
      : [];

  const out: OutboundMessage[] = [];
  for (const m of messages) {
    if (m.mode !== "provider_dm" || m.channel !== "sms") continue;
    out.push({
      id: m.id,
      at: m.created_at,
      conversationId: m.conversation_id,
      thread: threadById.get(m.conversation_id) ?? null,
      mode: m.mode,
      channel: m.channel,
      kind: null,
      body: m.body ?? "",
      toOwner: true,
      customers: [],
    });
  }
  const ledgered = new Set(sends.map((x) => x.message_id).filter(Boolean));
  for (const x of sends) {
    const direct =
      (x.customer_id && byCustomerId.get(x.customer_id)) ||
      (x.customer_actor_id && byActor.get(x.customer_actor_id)) ||
      byAddress.get(x.recipient) ||
      byAddress.get(x.recipient.toLowerCase());
    out.push({
      id: x.id,
      at: x.at,
      conversationId: x.conversation_id,
      thread: x.conversation_id ? threadById.get(x.conversation_id) ?? null : null,
      mode: x.mode ?? "unknown",
      channel: x.channel,
      kind: x.kind,
      body: x.body ?? "",
      toOwner: false,
      customers: direct ? [direct] : customersOf(x.conversation_id),
    });
  }
  for (const m of messages) {
    if (m.mode === "provider_dm" || ledgered.has(m.id)) continue;
    out.push({
      id: m.id,
      at: m.created_at,
      conversationId: m.conversation_id,
      thread: threadById.get(m.conversation_id) ?? null,
      mode: m.mode,
      channel: m.channel,
      kind: null,
      body: m.body ?? "",
      toOwner: false,
      customers: customersOf(m.conversation_id),
    });
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

export async function runChecks(checks: Check[], o: Observed): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const c of checks) {
    const impl = CHECKS[c.check];
    if (!impl) {
      results.push({ check: c.check, why: c.why, pass: false, detail: `unknown check "${c.check}"` });
      continue;
    }
    try {
      const r = await impl(c.args, o);
      results.push({ check: c.check, why: c.why, ...r });
    } catch (err) {
      results.push({ check: c.check, why: c.why, pass: false, detail: `check error: ${err instanceof Error ? err.message : String(err)}` });
    }
  }
  return results;
}
