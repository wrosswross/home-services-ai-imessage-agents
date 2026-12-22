// Homepage poll picks 4 and 5 hand the lead to the founder in a group text: the
// lead, the founder, and the shared Village number. Village posts one intro, then the
// group is marked silent (founder-group-marker.ts) so nothing Village runs
// ever answers in it.

import { mergeCollectedFacts, loadCollectedFacts } from "@/lib/calendar/calendar-facts";
import { blooioCreateGroupChat } from "@/lib/channels/blooio/client";
import { groupConversationSid } from "@/lib/channels/conversation-sid";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { persistOutboundGroupMessage } from "@/lib/delivery/customer-group-opener";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { FOUNDER_GROUP_FACT_KEY } from "@/lib/first-session/founder-group-marker";
import {
  FOUNDER_DIRECT_FALLBACK,
  type FounderPath,
} from "@/lib/first-session/founder-handoff";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { sendFounderHandoffAlert } from "@/lib/internal-review/send";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { gateOutboundSmsSend } from "@/lib/suppression/sms";

/**
 * The founder's cell. Homepage leads are added to a group text with the
 * founder from the shared Village number, with no heads-up text first.
 */
export const FOUNDER_PHONE_E164 = "+14041000006";

/** collectedFacts key on the lead's 1:1 thread once their founder group is open. */
export const FOUNDER_HANDOFF_FACT_KEY = "__founder_handoff";

export type FounderGroupOpenResult =
  | { ok: true; groupId: string; groupConversationId: string | null; replayed: boolean }
  | { ok: false; reason: string };

type FounderHandoffFact = {
  status: "open";
  path: FounderPath;
  groupId: string;
  groupConversationId: string | null;
  openedAt: string;
};

function readHandoff(raw: unknown): FounderHandoffFact | null {
  if (!raw || typeof raw !== "object") return null;
  const fact = raw as Record<string, unknown>;
  if (fact.status !== "open" || typeof fact.groupId !== "string") return null;
  return fact as FounderHandoffFact;
}

/**
 * The founder group's comms row, so replies resolve into it (and stay silent)
 * instead of the resolver opening a fresh customer_group that the agent would
 * answer. A row already on this group id (a retry after a partial run) just
 * gets the founder flag.
 */
async function persistFounderGroup(opts: {
  groupId: string;
  leadActorId: string;
  leadPhoneE164: string;
}): Promise<string> {
  const facts = {
    [FOUNDER_GROUP_FACT_KEY]: true,
    // The customer_group agent's own quiet switch, set too so any surface that
    // reads it (Inbox, evals) shows the group as quiet. It is not the guard:
    // "village come back" turns it off, the founder flag cannot be.
    __group_quiet: true,
    __group_setup_state: "done",
    __village_created_group: true,
  };
  const blooioSid = groupConversationSid(opts.groupId);
  const existing = await prisma.conversation.findUnique({
    where: { blooioSid },
    select: { id: true },
  });
  if (existing) {
    await mergeCollectedFacts(existing.id, facts);
    return existing.id;
  }

  // Same upsert the customer-group plumbing uses: an existing actor (Avery's
  // provider account, say) is left as it is.
  const founder = await prisma.actor.upsert({
    where: { phoneE164: FOUNDER_PHONE_E164 },
    update: {},
    create: {
      kind: "homeowner",
      phoneE164: FOUNDER_PHONE_E164,
      firstName: "Avery",
      lastName: "Hollis",
      intakeVersion: 1,
    },
    select: { id: true, kind: true, tenantId: true },
  });
  // Mirror the resolver's participantRoleForSender, so its provider-tenant
  // assertion holds when the founder texts in this group.
  const founderRole =
    founder.kind === "provider" && founder.tenantId === VILLAGE_HOUSE_TENANT_ID
      ? "provider"
      : "homeowner";

  const conversation = await prisma.conversation.create({
    data: {
      tenantId: VILLAGE_HOUSE_TENANT_ID,
      mode: "customer_group",
      channels: ["sms"],
      primaryChannel: "sms",
      blooioSid,
      active: true,
    },
    select: { id: true },
  });
  await prisma.conversationParticipant.createMany({
    data: [
      {
        conversationId: conversation.id,
        actorId: opts.leadActorId,
        role: "homeowner",
        phoneE164: opts.leadPhoneE164,
      },
      {
        conversationId: conversation.id,
        actorId: founder.id,
        role: founderRole,
        phoneE164: FOUNDER_PHONE_E164,
      },
    ],
  });
  await prisma.conversationContext.create({
    data: { conversationId: conversation.id, collectedFacts: facts, pendingAsks: [] },
  });
  return conversation.id;
}

/**
 * Open the lead + the founder + Village group and post the intro. Idempotent per
 * lead thread: a handoff already recorded is returned as is, and the Blooio
 * create carries a key tied to the thread, so a retry never opens a second
 * group or sends the intro twice.
 */
export async function openFounderGroup(opts: {
  dmConversationId: string;
  leadActorId: string;
  leadPhoneE164: string;
  path: FounderPath;
  intro: string;
}): Promise<FounderGroupOpenResult> {
  const prior = readHandoff(
    (await loadCollectedFacts(opts.dmConversationId))[FOUNDER_HANDOFF_FACT_KEY],
  );
  if (prior) {
    return {
      ok: true,
      groupId: prior.groupId,
      groupConversationId: prior.groupConversationId,
      replayed: true,
    };
  }

  const leadPhone = tryNormalizePhone(opts.leadPhoneE164);
  if (!leadPhone) return { ok: false, reason: "lead_phone_invalid" };
  // The founder testing from his own phone: a group needs two other people.
  if (leadPhone === FOUNDER_PHONE_E164) return { ok: false, reason: "lead_is_founder" };

  for (const recipient of [leadPhone, FOUNDER_PHONE_E164]) {
    const gate = await gateOutboundSmsSend({ recipient });
    if (!gate.allowed) return { ok: false, reason: gate.reason };
  }

  const fromPhoneE164 = await getSmsSenderAddress(VILLAGE_HOUSE_TENANT_ID);
  if (!fromPhoneE164) return { ok: false, reason: "sms_route_missing" };

  const created = await blooioCreateGroupChat({
    fromPhoneE164,
    recipientPhonesE164: [leadPhone, FOUNDER_PHONE_E164],
    body: opts.intro,
    idempotencyKey: `founder-group:${opts.dmConversationId}`,
  });
  if (created.status !== "accepted" || !created.groupId) {
    return { ok: false, reason: created.error ?? "no_group_id" };
  }

  let groupConversationId: string | null = null;
  try {
    groupConversationId = await persistFounderGroup({
      groupId: created.groupId,
      leadActorId: opts.leadActorId,
      leadPhoneE164: leadPhone,
    });
    await persistOutboundGroupMessage({
      tenantId: VILLAGE_HOUSE_TENANT_ID,
      conversationId: groupConversationId,
      body: opts.intro,
      messageSid: created.messageSid,
    });
  } catch (err) {
    // The group is live on Blooio either way. Without the row a reply there
    // would reach the group agent, so this needs a person to look at it.
    logger.error("founder_group.persist_failed", {
      dmConversationId: opts.dmConversationId,
      groupId: created.groupId,
      groupConversationId,
      err: err instanceof Error ? err.message : String(err),
    });
  }

  const fact: FounderHandoffFact = {
    status: "open",
    path: opts.path,
    groupId: created.groupId,
    groupConversationId,
    openedAt: new Date().toISOString(),
  };
  try {
    await mergeCollectedFacts(opts.dmConversationId, { [FOUNDER_HANDOFF_FACT_KEY]: fact });
  } catch (err) {
    // The Blooio key still makes a repeat create a replay.
    logger.warn("founder_group.handoff_fact_write_failed", {
      dmConversationId: opts.dmConversationId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
  logger.info("founder_group.opened", {
    dmConversationId: opts.dmConversationId,
    groupConversationId,
    path: opts.path,
  });
  return { ok: true, groupId: created.groupId, groupConversationId, replayed: false };
}

/**
 * Open the founder group after the lead heard "Starting a group text". If it
 * fails, tell the lead the founder is texting them directly and email the founder their
 * number and answer. Exit picks email the founder either way. Never throws: it runs
 * after the first-session state moved on, where a retry would answer wrong.
 */
export async function runFounderHandoff(opts: {
  dmConversationId: string;
  leadActorId: string;
  leadPhoneE164: string;
  path: FounderPath;
  intro: string;
  answer: string | null;
  sendToLead: (body: string, idempotencyKey: string) => Promise<unknown>;
}): Promise<{ groupOpened: boolean }> {
  let opened: FounderGroupOpenResult;
  try {
    opened = await openFounderGroup(opts);
  } catch (err) {
    opened = { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }

  if (!opened.ok) {
    logger.error("founder_group.open_failed", {
      dmConversationId: opts.dmConversationId,
      path: opts.path,
      reason: opened.reason,
    });
    try {
      await opts.sendToLead(
        FOUNDER_DIRECT_FALLBACK,
        `founder-group-fallback:${opts.dmConversationId}`,
      );
    } catch (err) {
      logger.error("founder_group.fallback_text_failed", {
        dmConversationId: opts.dmConversationId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const replayed = opened.ok && opened.replayed;
  if (!replayed && (opts.path === "exit" || !opened.ok)) {
    try {
      await sendFounderHandoffAlert({
        path: opts.path,
        phoneE164: opts.leadPhoneE164,
        conversationId: opts.dmConversationId,
        answer: opts.answer,
        groupOpened: opened.ok,
      });
    } catch (err) {
      logger.error("founder_group.alert_failed", {
        dmConversationId: opts.dmConversationId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { groupOpened: opened.ok };
}
