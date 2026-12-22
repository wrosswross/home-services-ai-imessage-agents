// resolveContext() is the safety nexus of the agent layer. It runs before
// every LLM call and deterministically establishes who is sending, which
// tenant owns the conversation, and what role the sender has. The resulting
// Ctx is frozen so no downstream code can mutate it.
//
// Three rules keep that guarantee:
//   - Tenant identity never comes from message content.
//   - Tools never call this function; they read the Ctx it produced.
//   - A Ctx for a live conversation is only built here. The exceptions are
//     background jobs with no sender (memory and commitment extraction, the
//     eval runner), which build a system Ctx with role "ai", and the group
//     agent, which narrows an existing Ctx for one recipient.

import assert from "node:assert/strict";

import {
  Prisma,
  type ActorKind,
  type ConversationChannel,
  type ConversationMode,
  type ParticipantRole,
} from "@prisma/client";

import { prisma } from "./prisma";
import { logger } from "./logger";
import { findActorByEmail } from "./identity/find-actor-by-email";
import { normalizeEmail } from "./identity/normalize";
import {
  VILLAGE_HOUSE_TENANT_ID,
  VILLAGE_REPLIES_EMAIL,
  VILLAGE_WELCOME_EMAIL,
} from "./constants";
import { findReplyRoute, stripReplyTag, type ReplyRoute } from "./email/reply-routes";
import { isSmsSuppressed } from "./suppression/sms";
import { dmConversationSid, isSyntheticProviderSid } from "./channels/conversation-sid";

// ─── Public types ─────────────────────────────────────────────────────────────

export type Ctx = Readonly<{
  conversationId: string;
  mode: ConversationMode;
  channel: ConversationChannel;
  tenantId: string;
  actorId: string;
  role: ParticipantRole;
  participants: ReadonlyArray<{
    actorId: string;
    role: ParticipantRole;
    name: string | null;
  }>;
  scopedToProviderProfileId: string | null;
  /** True when the conversation is via the Village support inbox. */
  isSupport?: boolean;
  /**
   * True when the conversation is a reply to the Village waitlist welcome
   * inbox. The sender is a not-yet-onboarded provider on the early-access
   * waitlist, so replies are handled by the waitlist agent (product preview),
   * not the homeowner concierge agent.
   */
  isWaitlist?: boolean;
}>;

export type InboundEvent =
  | {
      channel: "sms";
      fromPhoneE164: string;
      toPhoneE164: string;
      blooioMessageSid: string;
      blooioConversationSid: string;
      body: string;
      receivedAt: Date;
      /** Participant list from Blooio group messages. Used by determineMode to
       *  detect whether other members are known homeowners or crew before asking
       *  the provider the setup question. */
      groupParticipants?: Array<{ identifier?: string; name?: string | null }>;
    }
  | {
      channel: "email";
      fromEmail: string;
      fromDisplayName: string | null;
      toEmails: string[];
      ccEmails: string[];
      agentmailThreadId: string;
      agentmailMessageId: string;
      subject: string;
      bodyText: string;
      bodyHtml: string | null;
      inReplyTo: string | null;
      references: string[];
      receivedAt: Date;
    };

// ─── Resolution ───────────────────────────────────────────────────────────────

/**
 * Resolve an inbound message to a frozen Ctx describing actor, role, mode,
 * tenant, and participants.
 *
 * Returns `null` when the message should be silently dropped (unknown sender on
 * a restrictive endpoint, suppressed sender, address we don't own, etc.).
 *
 * Throws on assertion failures: those indicate bugs, not expected drops.
 *
 * The steps, in order: find the receiving endpoint, drop suppressed senders,
 * identify the sender, decide their tenant, find or open the conversation,
 * load participants, build the frozen Ctx, then assert it is safe.
 */
export async function resolveContext(
  event: InboundEvent,
): Promise<Ctx | null> {
  const endpoint = await findEndpoint(event);
  if (!endpoint) {
    logger.info("resolver: no matching endpoint — drop", {
      channel: event.channel,
      to: event.channel === "sms" ? event.toPhoneE164 : event.toEmails,
    });
    return null;
  }

  if (await isSenderSuppressed(event, endpoint)) return null;

  const actor = await findOrCreateSender(event, endpoint);
  if (!actor) return null;

  const tenant = await resolveSenderTenant(event, endpoint, actor);

  const conversation =
    (await findCurrentConversation(event, endpoint, actor, tenant)) ??
    (await openConversation(event, endpoint, actor, tenant));
  if (!conversation) return null;

  const { senderRole, participants } = await loadParticipantsWithSender(
    event,
    conversation,
    actor,
    tenant.effectiveTenantId,
  );

  const ctx = buildCtx(event, endpoint, conversation, actor, senderRole, participants);
  await assertCtxIsSafe(ctx, endpoint, conversation, actor, tenant.effectiveTenantId);

  await prisma.conversation.update({
    where: { id: conversation.id },
    data: { lastInboundAt: event.receivedAt },
  });

  return ctx;
}

// ─── Steps of resolveContext, in the order they run ──────────────────────────

const senderAddressOf = (event: InboundEvent): string =>
  event.channel === "sms" ? event.fromPhoneE164 : event.fromEmail;

const isGroupSid = (event: InboundEvent): boolean =>
  event.channel === "sms" && event.blooioConversationSid.startsWith("group:");

const isUniqueConflict = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

/**
 * True when the sender has opted out. SMS suppression is global, because one
 * shared number serves every tenant (see src/lib/suppression/sms.ts). Email
 * suppression is per tenant (per-inbox bounce, complaint or unsubscribe).
 */
async function isSenderSuppressed(
  event: InboundEvent,
  endpoint: EndpointRow,
): Promise<boolean> {
  const senderAddress = senderAddressOf(event);
  const suppressed =
    event.channel === "sms"
      ? await isSmsSuppressed(event.fromPhoneE164)
      : (await prisma.suppression.findFirst({
          where: {
            tenantId: endpoint.tenantId,
            channel: "email",
            address: senderAddress,
            allowedAt: null,
          },
          select: { id: true },
        })) !== null;

  if (suppressed) {
    logger.info("resolver: suppressed sender — drop", {
      tenantId: endpoint.tenantId,
      address: senderAddress,
    });
  }
  return suppressed;
}

/**
 * The sender's Actor. An unknown sender becomes a homeowner on an open
 * endpoint and is dropped (null) on a restrictive one.
 */
async function findOrCreateSender(
  event: InboundEvent,
  endpoint: EndpointRow,
): Promise<ActorRow | null> {
  const known = await findActor(event);
  if (known) return known;

  const isOpenEndpoint =
    endpoint.purpose === "primary" ||
    endpoint.purpose === "homeowner_intake" ||
    endpoint.purpose === "support";
  if (isOpenEndpoint) return createHomeownerActor(event);

  logger.info("resolver: unknown sender on restrictive endpoint — drop", {
    tenantId: endpoint.tenantId,
    purpose: endpoint.purpose,
    address: senderAddressOf(event),
  });
  return null;
}

type SenderTenant = {
  /** The tenant this turn runs under. */
  effectiveTenantId: string;
  /** Set when a reply to provider-sent mail named the tenant. */
  replyRoute: ReplyRoute | null;
};

/**
 * Which tenant the sender belongs to.
 *
 * On the shared switchboard the tenant comes from the sender (provider, crew
 * or parent), never from the endpoint's house-tenant ownership. Dedicated
 * endpoints keep destination-first routing (endpoint.tenantId).
 *
 * On the shared replies inbox, a customer replying to mail a provider sent
 * through Resend is routed by the reply code (or by the provider who last
 * emailed them). Only senders the switchboard left on the house tenant are
 * moved, so a provider or crew member is always routed by who they are.
 */
async function resolveSenderTenant(
  event: InboundEvent,
  endpoint: EndpointRow,
  actor: ActorRow,
): Promise<SenderTenant> {
  const switchboardTenantId = await resolveEffectiveTenantId(endpoint, actor);

  const replyRoute =
    event.channel === "email" && endpoint.address === VILLAGE_REPLIES_EMAIL
      ? await findReplyRoute({
          toEmails: event.toEmails,
          ccEmails: event.ccEmails,
          fromEmail: event.fromEmail,
        })
      : null;

  if (replyRoute === null || switchboardTenantId !== endpoint.tenantId) {
    return { effectiveTenantId: switchboardTenantId, replyRoute: null };
  }

  logger.info("resolver: shared replies routed by code", {
    tenantId: replyRoute.tenantId,
    kind: replyRoute.kind,
  });
  return { effectiveTenantId: replyRoute.tenantId, replyRoute };
}

/**
 * The conversation this message continues, or null when a new one is needed.
 */
async function findCurrentConversation(
  event: InboundEvent,
  endpoint: EndpointRow,
  actor: ActorRow,
  tenant: SenderTenant,
): Promise<ConversationRow | null> {
  const existing = await findConversation(event);

  // Shared line, 1:1 text: the thread belongs to a different account than the
  // sender does now. Someone who signed up by text was a house-tenant prospect
  // and is now a provider; a phone moved off one account onto another. The
  // tenant assertions would fail every turn (a new provider once got no reply
  // to anything after signup), so retire the old thread's key and start a
  // fresh thread under the account the sender belongs to now.
  const senderChangedAccount =
    existing !== null &&
    endpoint.isShared &&
    event.channel === "sms" &&
    !isGroupSid(event) &&
    existing.mode !== "customer_group" &&
    existing.mode !== "team_group" &&
    existing.tenantId !== tenant.effectiveTenantId;

  if (existing && senderChangedAccount && event.channel === "sms") {
    await retireThreadKey(existing.id, event.blooioConversationSid);
    logger.info("resolver: sender's account changed, started a new thread", {
      retiredConversationId: existing.id,
      fromTenantId: existing.tenantId,
      toTenantId: tenant.effectiveTenantId,
      actorKind: actor.kind,
    });
  } else if (existing) {
    return existing;
  }

  // A routed reply joins the customer thread the email was sent from.
  if (tenant.replyRoute && event.channel === "email") {
    return adoptReplyRouteConversation(
      tenant.replyRoute,
      tenant.effectiveTenantId,
      event.agentmailThreadId,
    );
  }
  return null;
}

/**
 * Start (or adopt) a conversation for a message that matched none. Returns
 * null when no conversation mode fits the sender, which drops the message.
 */
async function openConversation(
  event: InboundEvent,
  endpoint: EndpointRow,
  actor: ActorRow,
  tenant: SenderTenant,
): Promise<ConversationRow | null> {
  const { effectiveTenantId } = tenant;
  const isGroup = isGroupSid(event);
  const groupParticipants =
    event.channel === "sms" ? (event.groupParticipants ?? []) : [];
  const mode = await determineMode(
    actor,
    effectiveTenantId,
    endpoint,
    isGroup,
    groupParticipants,
  );
  if (!mode) {
    logger.info("resolver: cannot determine conversation mode — drop", {
      tenantId: effectiveTenantId,
      actorId: actor.id,
      actorKind: actor.kind,
    });
    return null;
  }

  const isSharedDirectText =
    endpoint.isShared && event.channel === "sms" && !isGroup;

  if (isSharedDirectText && event.channel === "sms" && mode.mode === "provider_dm") {
    const pinned = await pinToCustomerThread(event, effectiveTenantId);
    if (pinned) return pinned;
  }

  if (
    isSharedDirectText &&
    event.channel === "sms" &&
    (mode.mode === "provider_dm" || mode.mode === "crew_dm")
  ) {
    const adopted = await adoptOutboundThread(
      event.blooioConversationSid,
      effectiveTenantId,
      mode.mode,
      actor.id,
    );
    if (adopted) return adopted;
  }

  return createConversation(event, endpoint, actor, tenant, mode);
}

/**
 * A provider phone that just received a customer SMS must stay on that
 * customer thread: chat identity wins over sender-as-provider_dm.
 */
async function pinToCustomerThread(
  event: Extract<InboundEvent, { channel: "sms" }>,
  tenantId: string,
): Promise<ConversationRow | null> {
  const customerThread = await findAdoptableCustomerConversation(
    tenantId,
    event.fromPhoneE164,
    event.toPhoneE164,
  );
  if (!customerThread) return null;

  try {
    await prisma.conversation.update({
      where: { id: customerThread.id },
      data: { blooioSid: event.blooioConversationSid },
    });
  } catch (err) {
    // Another thread already holds this key; the customer thread still wins.
    if (!isUniqueConflict(err)) throw err;
  }
  logger.info("resolver: pinned inbound to customer conversation", {
    conversationId: customerThread.id,
    tenantId,
    mode: customerThread.mode,
    blooioSid: event.blooioConversationSid,
  });
  return customerThread;
}

/**
 * Outbound-initiated provider and crew threads often used a synthetic or
 * bare-phone key. When the real key misses, heal the split by stamping the
 * inbound key onto the existing active thread.
 */
async function adoptOutboundThread(
  blooioSid: string,
  tenantId: string,
  mode: "provider_dm" | "crew_dm",
  actorId: string,
): Promise<ConversationRow | null> {
  const adoptable = await findAdoptableConversation(tenantId, mode, actorId);
  if (!adoptable) return null;

  try {
    await prisma.conversation.update({
      where: { id: adoptable.id },
      data: { blooioSid },
    });
  } catch (err) {
    // blooioSid is unique: on a race the caller creates a new conversation.
    if (!isUniqueConflict(err)) throw err;
    logger.info("resolver: adopt blooioSid conflict — creating new conversation", {
      conversationId: adoptable.id,
      blooioSid,
    });
    return null;
  }
  logger.info("resolver: adopted conversation for inbound SID", {
    conversationId: adoptable.id,
    tenantId,
    mode,
    blooioSid,
  });
  return adoptable;
}

/** Create the conversation and add the sender as its first participant. */
async function createConversation(
  event: InboundEvent,
  endpoint: EndpointRow,
  actor: ActorRow,
  tenant: SenderTenant,
  mode: ModeResult,
): Promise<ConversationRow> {
  const { effectiveTenantId } = tenant;
  const scopedToProviderProfileId =
    mode.mode === "parent_dm" ? mode.scopedToProviderProfileId : null;
  // The shared house endpoint is not a provider profile, so never link it.
  // A routed reply on the shared replies inbox is this provider's customer.
  const linkedProviderProfileId =
    mode.mode === "homeowner_dm" &&
    (!endpoint.isShared || tenant.replyRoute !== null) &&
    (endpoint.purpose === "primary" || endpoint.purpose === "homeowner_intake")
      ? effectiveTenantId
      : null;

  const conversation = await prisma.conversation.create({
    data: {
      tenantId: effectiveTenantId,
      mode: mode.mode,
      channels: [event.channel],
      primaryChannel: event.channel,
      blooioSid: event.channel === "sms" ? event.blooioConversationSid : null,
      agentmailThreadId:
        event.channel === "email" ? event.agentmailThreadId : null,
      scopedToProviderProfileId,
      linkedProviderProfileId,
      active: true,
    },
    select: {
      id: true,
      tenantId: true,
      mode: true,
      scopedToProviderProfileId: true,
    },
  });

  await addSenderAsParticipant(event, conversation, actor);
  return conversation;
}

/**
 * Add the sender to the conversation. The tenant's own provider in a group is
 * role provider; a provider from tenant A texting tenant B is still a
 * homeowner there (a tenant mismatch falls back to the mode's default role).
 */
async function addSenderAsParticipant(
  event: InboundEvent,
  conversation: ConversationRow,
  actor: ActorRow,
): Promise<ParticipantRole> {
  const role = participantRoleForSender(
    actor,
    conversation.mode,
    conversation.tenantId,
  );
  await prisma.conversationParticipant.create({
    data: {
      conversationId: conversation.id,
      actorId: actor.id,
      role,
      phoneE164: event.channel === "sms" ? event.fromPhoneE164 : null,
      email: event.channel === "email" ? event.fromEmail : null,
    },
  });
  return role;
}

type ParticipantRow = {
  actorId: string;
  role: ParticipantRole;
  actor: { firstName: string | null; lastName: string | null };
};

function loadActiveParticipants(conversationId: string): Promise<ParticipantRow[]> {
  return prisma.conversationParticipant.findMany({
    where: { conversationId, removedAt: null },
    select: {
      actorId: true,
      role: true,
      actor: { select: { firstName: true, lastName: true } },
    },
  });
}

/**
 * The conversation's active participants and the sender's role among them.
 * A sender who is not yet a participant is added, and on email everyone on
 * the To and Cc lines is reconciled into the participant list.
 */
async function loadParticipantsWithSender(
  event: InboundEvent,
  conversation: ConversationRow,
  actor: ActorRow,
  effectiveTenantId: string,
): Promise<{ senderRole: ParticipantRole; participants: ParticipantRow[] }> {
  let participants = await loadActiveParticipants(conversation.id);

  let senderRole = participants.find((p) => p.actorId === actor.id)?.role;
  if (!senderRole) {
    senderRole = await addSenderAsParticipant(event, conversation, actor);
    participants = await loadActiveParticipants(conversation.id);
  }

  if (event.channel === "email") {
    await reconcileEmailParticipants(
      conversation.id,
      effectiveTenantId,
      [...event.toEmails, ...event.ccEmails],
      participants.map((p) => p.actorId),
    );
    participants = await loadActiveParticipants(conversation.id);
  }

  return { senderRole, participants };
}

/** Assemble the frozen Ctx every downstream tool reads. */
function buildCtx(
  event: InboundEvent,
  endpoint: EndpointRow,
  conversation: ConversationRow,
  actor: ActorRow,
  senderRole: ParticipantRole,
  participants: ParticipantRow[],
): Ctx {
  const isSupport = endpoint.purpose === "support";
  // Replies to the Village waitlist welcome inbox are pre-onboarding providers.
  const isWaitlist =
    event.channel === "email" && endpoint.address === VILLAGE_WELCOME_EMAIL;

  return Object.freeze({
    conversationId: conversation.id,
    mode: conversation.mode,
    channel: event.channel,
    // The support inbox uses the Village house tenant, not the endpoint's.
    tenantId: isSupport ? VILLAGE_HOUSE_TENANT_ID : conversation.tenantId,
    actorId: actor.id,
    role: senderRole,
    participants: Object.freeze(
      participants.map((p) => ({
        actorId: p.actorId,
        role: p.role,
        name:
          p.actor.firstName || p.actor.lastName
            ? [p.actor.firstName, p.actor.lastName].filter(Boolean).join(" ")
            : null,
      })),
    ),
    scopedToProviderProfileId: conversation.scopedToProviderProfileId ?? null,
    ...(isSupport ? { isSupport: true } : {}),
    ...(isWaitlist ? { isWaitlist: true } : {}),
  });
}

/**
 * Safety assertions. A failure here is a bug, never an expected drop, so each
 * one throws instead of passing silently.
 */
async function assertCtxIsSafe(
  ctx: Ctx,
  endpoint: EndpointRow,
  conversation: ConversationRow,
  actor: ActorRow,
  effectiveTenantId: string,
): Promise<void> {
  assertTenantMatches(ctx, endpoint, conversation, effectiveTenantId);

  if (ctx.role === "provider") assertProviderOwnsTenant(ctx, actor);
  if (ctx.role === "crew") await assertCrewBelongsToTenant(ctx, actor);
  if (ctx.role === "parent") await assertParentIsLinked(ctx, actor);

  assert(
    ctx.participants.some((p) => p.actorId === ctx.actorId),
    `SAFETY: sender actor ${ctx.actorId} not in participants list`,
  );
  assert(
    ctx.conversationId === conversation.id,
    `SAFETY: ctx.conversationId mismatch`,
  );
}

/**
 * The Ctx tenant must be the one the routing rules chose.
 *
 * - A dedicated endpoint owns its tenant. The support inbox is exempt because
 *   it overrides tenantId to the house tenant.
 * - On the shared switchboard the tenant is the sender's (effectiveTenantId).
 * - Group threads are the one exception to sender-derived tenancy: a
 *   customer_group or team_group is provider-owned by construction (created
 *   with the provider's tenant and a verified participant set), so the
 *   conversation's tenant is authoritative. Without this a customer replying
 *   in a provider's group on the shared number would fail, because a
 *   homeowner sender always derives the house tenant.
 */
function assertTenantMatches(
  ctx: Ctx,
  endpoint: EndpointRow,
  conversation: ConversationRow,
  effectiveTenantId: string,
): void {
  const isGroupConversation =
    conversation.mode === "customer_group" || conversation.mode === "team_group";

  if (!ctx.isSupport && !endpoint.isShared) {
    assert(
      ctx.tenantId === endpoint.tenantId,
      `SAFETY: ctx.tenantId (${ctx.tenantId}) !== endpoint.tenantId (${endpoint.tenantId})`,
    );
  }
  if (endpoint.isShared && !isGroupConversation) {
    assert(
      ctx.tenantId === effectiveTenantId,
      `SAFETY: ctx.tenantId (${ctx.tenantId}) !== effectiveTenantId (${effectiveTenantId})`,
    );
  }
}

function assertProviderOwnsTenant(ctx: Ctx, actor: ActorRow): void {
  // A null tenantId on a claimed provider means a bug in Actor creation.
  assert(
    actor.tenantId !== null,
    `SAFETY: provider actor ${actor.id} has null tenantId`,
  );
  assert(
    actor.tenantId === ctx.tenantId,
    `SAFETY: provider actor tenantId (${actor.tenantId}) !== ctx.tenantId (${ctx.tenantId})`,
  );
}

async function assertCrewBelongsToTenant(ctx: Ctx, actor: ActorRow): Promise<void> {
  if (ctx.mode === "team_group") {
    // Unregistered crew (actor.tenantId === null) are allowed in a team
    // group: the setup wizard registers them on the next turn. An actor who
    // already has a tenant must match this conversation's tenant, so a crew
    // member from another business cannot take part here.
    assert(
      actor.tenantId === null || actor.tenantId === ctx.tenantId,
      `SAFETY: crew actor ${actor.id} (tenant ${actor.tenantId}) cannot join team_group for tenant ${ctx.tenantId}`,
    );
    return;
  }

  // Every other mode requires a verified crew_members row for this tenant.
  const crewRecord = await prisma.crewMember.findFirst({
    where: { actorId: actor.id, tenantId: ctx.tenantId, revokedAt: null },
    select: { tenantId: true },
  });
  assert(
    crewRecord !== null,
    `SAFETY: no active CrewMember row for actor ${actor.id} in tenant ${ctx.tenantId}`,
  );
  assert(
    crewRecord.tenantId === ctx.tenantId,
    `SAFETY: crew tenantId mismatch for actor ${actor.id}`,
  );
}

async function assertParentIsLinked(ctx: Ctx, actor: ActorRow): Promise<void> {
  assert(
    ctx.scopedToProviderProfileId !== null,
    `SAFETY: parent_dm ctx missing scopedToProviderProfileId`,
  );
  const link = await prisma.providerParentLink.findFirst({
    where: {
      parentActorId: actor.id,
      providerProfileId: ctx.scopedToProviderProfileId,
      active: true,
    },
    select: { providerProfileId: true },
  });
  assert(
    link !== null,
    `SAFETY: no active ProviderParentLink for parent actor ${actor.id}`,
  );
}

// ─── App-session resolution ──────────────────────────────────────────────────

/**
 * Resolve a frozen Ctx for an in-app assistant session (channel "app").
 *
 * This is the ONE deliberate exception to "resolveContext() is the only Ctx
 * constructor": app sessions are not channel webhooks; the tenant identity
 * arrives via the BFF HMAC signature (already verified by the route), not a
 * phone number or email address, so `resolveContext()`'s endpoint/actor
 * matching does not apply. It lives here so the safety nexus stays in one
 * file, and it keeps the same guarantees: tenant identity is never taken from
 * message content, the conversation must belong to the tenant, and the Ctx is
 * frozen before any LLM call.
 *
 * Returns `null` when the conversation does not exist, belongs to a different
 * tenant, is not a provider_dm app session, or has no active provider
 * participant.
 */
export async function resolveAppSessionContext(
  tenantId: string,
  conversationId: string,
): Promise<Ctx | null> {
  const conversation = await prisma.conversation.findFirst({
    // tenantId in the WHERE clause (not checked after fetch) so a forged
    // conversation id from another tenant can never load at all.
    where: {
      id: conversationId,
      tenantId,
      mode: "provider_dm",
      primaryChannel: "app",
      active: true,
    },
    select: { id: true, tenantId: true, mode: true },
  });

  if (!conversation) {
    logger.info("resolver: app session not found for tenant — drop", {
      tenantId,
      conversationId,
    });
    return null;
  }

  const participants = await prisma.conversationParticipant.findMany({
    where: { conversationId: conversation.id, removedAt: null },
    select: {
      actorId: true,
      role: true,
      actor: { select: { firstName: true, lastName: true, tenantId: true } },
    },
  });

  const provider = participants.find((p) => p.role === "provider");
  if (!provider) {
    logger.warn("resolver: app session has no provider participant — drop", {
      tenantId,
      conversationId,
    });
    return null;
  }

  // Same invariant resolveContext() asserts for provider roles: the provider
  // actor must belong to this tenant.
  assert(
    provider.actor.tenantId === tenantId,
    `SAFETY: app-session provider actor ${provider.actorId} (tenant ${provider.actor.tenantId}) !== tenant ${tenantId}`,
  );

  return Object.freeze({
    conversationId: conversation.id,
    mode: conversation.mode,
    channel: "app" as ConversationChannel,
    tenantId,
    actorId: provider.actorId,
    role: "provider" as ParticipantRole,
    participants: Object.freeze(
      participants.map((p) => ({
        actorId: p.actorId,
        role: p.role,
        name:
          p.actor.firstName || p.actor.lastName
            ? [p.actor.firstName, p.actor.lastName].filter(Boolean).join(" ")
            : null,
      })),
    ),
    scopedToProviderProfileId: null,
  });
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

type EndpointRow = {
  id: string;
  tenantId: string;
  channel: ConversationChannel;
  address: string;
  purpose: "primary" | "homeowner_intake" | "team_internal" | "support";
  isShared: boolean;
};

async function findEndpoint(event: InboundEvent): Promise<EndpointRow | null> {
  if (event.channel === "sms") {
    return prisma.channelEndpoint.findFirst({
      where: { channel: "sms", address: event.toPhoneE164, active: true },
      select: {
        id: true,
        tenantId: true,
        channel: true,
        address: true,
        purpose: true,
        isShared: true,
      },
    });
  }

  // Email: match any of the toEmails against a known endpoint. A reply code
  // (replies+code@) is stripped so it matches the shared replies endpoint.
  for (const addr of event.toEmails) {
    let normalized: string;
    try {
      normalized = stripReplyTag(normalizeEmail(addr));
    } catch {
      continue;
    }
    const ep = await prisma.channelEndpoint.findFirst({
      where: { channel: "email", address: normalized, active: true },
      select: {
        id: true,
        tenantId: true,
        channel: true,
        address: true,
        purpose: true,
        isShared: true,
      },
    });
    if (ep) return ep;
  }
  return null;
}

/**
 * Resolve the tenant that owns this inbound turn.
 *
 * Dedicated endpoints: always the endpoint's tenant (destination-first).
 * Shared switchboard: derived from the sender actor (provider/crew/parent);
 * unknown/homeowner senders stay on the house tenant for intake.
 */
async function resolveEffectiveTenantId(
  endpoint: EndpointRow,
  actor: ActorRow,
): Promise<string> {
  if (!endpoint.isShared) {
    return endpoint.tenantId;
  }

  if (actor.kind === "provider" && actor.tenantId) {
    logger.info("resolver: switchboard sender-derived tenant", {
      actorKind: actor.kind,
      tenantId: actor.tenantId,
    });
    return actor.tenantId;
  }

  if (actor.kind === "crew") {
    const crewRow = await prisma.crewMember.findFirst({
      where: { actorId: actor.id, revokedAt: null },
      orderBy: { createdAt: "desc" },
      select: { tenantId: true },
    });
    if (crewRow) {
      logger.info("resolver: switchboard sender-derived tenant", {
        actorKind: actor.kind,
        tenantId: crewRow.tenantId,
      });
      return crewRow.tenantId;
    }
  }

  if (actor.kind === "parent") {
    const parentLink = await prisma.providerParentLink.findFirst({
      where: { parentActorId: actor.id, active: true },
      select: { providerProfileId: true },
    });
    if (parentLink) {
      // providerProfileId IS the tenantId in this codebase.
      logger.info("resolver: switchboard sender-derived tenant", {
        actorKind: actor.kind,
        tenantId: parentLink.providerProfileId,
      });
      return parentLink.providerProfileId;
    }
  }

  // Homeowner / unknown / ai / crew|parent without a link → house intake.
  return endpoint.tenantId;
}

/**
 * Find an outbound-initiated provider/crew DM that can be healed onto the
 * real Blooio inbound SID (null / synthetic "provider-dm:" / bare-phone SIDs).
 */
async function findAdoptableConversation(
  tenantId: string,
  mode: "provider_dm" | "crew_dm",
  actorId: string,
): Promise<ConversationRow | null> {
  const candidates = await prisma.conversation.findMany({
    where: {
      tenantId,
      mode,
      active: true,
      participants: {
        some: { actorId, removedAt: null },
      },
    },
    select: {
      id: true,
      tenantId: true,
      mode: true,
      scopedToProviderProfileId: true,
      blooioSid: true,
    },
    orderBy: { createdAt: "desc" },
    take: 20,
  });

  const match = candidates.find(
    (c) =>
      c.blooioSid === null ||
      isSyntheticProviderSid(c.blooioSid) ||
      !c.blooioSid.includes("_"),
  );
  if (!match) return null;
  return {
    id: match.id,
    tenantId: match.tenantId,
    mode: match.mode,
    scopedToProviderProfileId: match.scopedToProviderProfileId,
  };
}

/** Prefer a live customer SMS thread over opening a new provider_dm. */
async function findAdoptableCustomerConversation(
  tenantId: string,
  fromPhoneE164: string,
  villagePhoneE164: string,
): Promise<ConversationRow | null> {
  const expectedSid = dmConversationSid(fromPhoneE164, villagePhoneE164);
  const found = await prisma.conversation.findFirst({
    where: {
      tenantId,
      active: true,
      mode: { in: ["homeowner_dm", "customer_group"] },
      OR: [
        { blooioSid: expectedSid },
        { blooioSid: fromPhoneE164 },
        {
          blooioSid: {
            startsWith: `pending-customer-group:${tenantId}:${fromPhoneE164}`,
          },
        },
        {
          participants: {
            some: { phoneE164: fromPhoneE164, removedAt: null },
          },
        },
      ],
    },
    select: {
      id: true,
      tenantId: true,
      mode: true,
      scopedToProviderProfileId: true,
      blooioSid: true,
    },
    orderBy: [{ lastOutboundAt: "desc" }, { updatedAt: "desc" }],
  });
  if (!found) return null;
  if (found.blooioSid && isSyntheticProviderSid(found.blooioSid)) return null;
  return {
    id: found.id,
    tenantId: found.tenantId,
    mode: found.mode,
    scopedToProviderProfileId: found.scopedToProviderProfileId,
  };
}

type ActorRow = {
  id: string;
  kind: ActorKind;
  tenantId: string | null;
  firstName: string | null;
  lastName: string | null;
};

async function findActor(event: InboundEvent): Promise<ActorRow | null> {
  if (event.channel === "sms") {
    return prisma.actor.findUnique({
      where: { phoneE164: event.fromPhoneE164 },
      select: { id: true, kind: true, tenantId: true, firstName: true, lastName: true },
    });
  }

  const actor = await findActorByEmail(event.fromEmail);
  if (!actor) return null;
  return {
    id: actor.id,
    kind: actor.kind,
    tenantId: actor.tenantId,
    firstName: actor.firstName,
    lastName: actor.lastName,
  };
}

async function createHomeownerActor(event: InboundEvent): Promise<ActorRow> {
  return prisma.actor.create({
    data: {
      kind: "homeowner",
      phoneE164: event.channel === "sms" ? event.fromPhoneE164 : null,
      email:
        event.channel === "email"
          ? normalizeEmail(event.fromEmail)
          : null,
      intakeVersion: 1,
    },
    select: { id: true, kind: true, tenantId: true, firstName: true, lastName: true },
  });
}

type ConversationRow = {
  id: string;
  tenantId: string;
  mode: ConversationMode;
  scopedToProviderProfileId: string | null;
};

/**
 * The customer thread a reply code points at, claimed for this AgentMail
 * thread so later replies match directly. Only a live customer-facing thread
 * of the same tenant qualifies: a code saved from a provider's own chat must
 * never pull a homeowner into it.
 */
async function adoptReplyRouteConversation(
  route: ReplyRoute,
  tenantId: string,
  agentmailThreadId: string,
): Promise<ConversationRow | null> {
  if (!route.conversationId) return null;
  const conv = await prisma.conversation.findUnique({
    where: { id: route.conversationId },
    select: {
      id: true,
      tenantId: true,
      mode: true,
      scopedToProviderProfileId: true,
      active: true,
      channels: true,
      agentmailThreadId: true,
    },
  });
  if (
    !conv ||
    !conv.active ||
    conv.tenantId !== tenantId ||
    (conv.mode !== "homeowner_dm" && conv.mode !== "customer_group")
  ) {
    return null;
  }

  if (!conv.agentmailThreadId || !conv.channels.includes("email")) {
    try {
      await prisma.conversation.update({
        where: { id: conv.id },
        data: {
          ...(conv.agentmailThreadId ? {} : { agentmailThreadId }),
          ...(conv.channels.includes("email")
            ? {}
            : { channels: { push: "email" } }),
        },
      });
    } catch (err) {
      // agentmailThreadId is unique; another thread claimed it first.
      if (
        !(
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === "P2002"
        )
      ) {
        throw err;
      }
    }
  }

  return {
    id: conv.id,
    tenantId: conv.tenantId,
    mode: conv.mode,
    scopedToProviderProfileId: conv.scopedToProviderProfileId,
  };
}

/**
 * Free a thread's SMS key so the next text opens a new thread. The old thread
 * keeps its history and is marked inactive.
 */
async function retireThreadKey(conversationId: string, blooioSid: string): Promise<void> {
  await prisma.conversation.update({
    where: { id: conversationId },
    data: {
      blooioSid: `${blooioSid}:retired:${Date.now()}`,
      active: false,
    },
  });
}

async function findConversation(
  event: InboundEvent,
): Promise<ConversationRow | null> {
  if (event.channel === "sms") {
    return prisma.conversation.findUnique({
      where: { blooioSid: event.blooioConversationSid },
      select: {
        id: true,
        tenantId: true,
        mode: true,
        scopedToProviderProfileId: true,
      },
    });
  }

  return prisma.conversation.findUnique({
    where: { agentmailThreadId: event.agentmailThreadId },
    select: {
      id: true,
      tenantId: true,
      mode: true,
      scopedToProviderProfileId: true,
    },
  });
}

type ModeResult =
  | { mode: Exclude<ConversationMode, "parent_dm">; scopedToProviderProfileId?: never }
  | { mode: "parent_dm"; scopedToProviderProfileId: string };

/**
 * Determine the conversation mode for a NEW conversation.
 *
 * CRITICAL SAFETY RULE (dedicated endpoints): "sender belongs to this tenant"
 * REQUIRES that the actor's tenantId strictly equals the endpoint's tenantId.
 * A provider from tenant A sending to tenant B's dedicated endpoint is NOT a
 * provider_dm; they are treated as a homeowner.
 *
 * Shared (isShared) switchboard endpoints: the caller passes a sender-derived
 * tenantId (see resolveEffectiveTenantId), so a registered provider resolves
 * to provider_dm for their OWN tenant. The actor.tenantId === tenantId check
 * below still applies: it now compares against the sender's tenant.
 *
 * When isGroup=true the caller is creating a group conversation for the first
 * time. Group mode is inferred using smart participant detection:
 *   1. If any non-Village participant is a known homeowner → customer_group.
 *   2. If all non-Village participants are known registered crew → team_group.
 *   3. Unknown participants → customer_group (safe default; setup wizard asks
 *      the provider on the next turn to confirm crew or customer).
 * Falls back to sender-based heuristic when groupParticipants is empty.
 */
async function determineMode(
  actor: ActorRow,
  tenantId: string,
  endpoint: EndpointRow,
  isGroup = false,
  groupParticipants: Array<{ identifier?: string; name?: string | null }> = [],
): Promise<ModeResult | null> {
  // Group conversations (created when a group_id arrives for the first time).
  if (isGroup && endpoint.purpose === "primary") {
    // Smart detection: check other participants against known actors.
    // Exclude Village's own endpoint address so we don't look up our own number.
    const otherPhones = groupParticipants
      .map((p) => p.identifier?.trim())
      .filter((id): id is string => Boolean(id) && id !== endpoint.address);

    if (otherPhones.length > 0) {
      let allKnownCrew = true;
      let sawConfirmedCrew = false;

      for (const phone of otherPhones) {
        const knownActor = await prisma.actor.findUnique({
          where: { phoneE164: phone },
          select: { id: true, kind: true, tenantId: true },
        });

        if (!knownActor) {
          // Unknown participant: cannot auto-detect, default to customer_group.
          // The group setup wizard will ask the provider to clarify.
          allKnownCrew = false;
          continue;
        }

        if (knownActor.kind === "homeowner") {
          // Confirmed homeowner in participants → this is a customer group.
          return { mode: "customer_group" };
        }

        if (knownActor.kind === "provider" && knownActor.tenantId === tenantId) {
          // The provider who owns this tenant is commonly a participant in
          // job-assignment group texts alongside the crew member (see
          // assignCrewToBooking's buildCrewNotifyRecipients). Their presence
          // must NOT disqualify the group from being a team_group; mirrors
          // the same exclusion in beginGroupSetup() (src/lib/group/setup.ts).
          continue;
        }

        if (knownActor.kind === "crew") {
          const crewRow = await prisma.crewMember.findFirst({
            where: { actorId: knownActor.id, tenantId, revokedAt: null },
            select: { id: true },
          });
          if (crewRow) {
            sawConfirmedCrew = true;
          } else {
            allKnownCrew = false; // crew actor but not registered to this tenant
          }
        } else {
          // parent, ai, or a provider from another tenant; not a crew member here.
          allKnownCrew = false;
        }
      }

      // Require at least one confirmed crew participant so a group containing
      // only the tenant's own provider (no crew yet) doesn't default to
      // team_group.
      if (allKnownCrew && sawConfirmedCrew) return { mode: "team_group" };
      // Mixed or unknown → safe default; setup wizard handles disambiguation
      return { mode: "customer_group" };
    }

    // No participant list available: fall back to sender-based heuristic.
    if (actor.kind === "provider" && actor.tenantId === tenantId) {
      return { mode: "team_group" };
    }
    const crewInGroup = await prisma.crewMember.findFirst({
      where: { actorId: actor.id, tenantId, revokedAt: null },
      select: { tenantId: true },
    });
    if (crewInGroup) return { mode: "team_group" };
    return { mode: "customer_group" };
  }

  // Provider check: actor.tenantId must be non-null and match exactly.
  if (actor.kind === "provider" && actor.tenantId === tenantId) {
    return { mode: "provider_dm" };
  }

  // Crew check.
  const crewMembership = await prisma.crewMember.findFirst({
    where: { actorId: actor.id, tenantId, revokedAt: null },
    select: { tenantId: true },
  });
  if (crewMembership) {
    return { mode: "crew_dm" };
  }

  // Parent check: look for a ProviderParentLink where the linked provider
  // profile belongs to this tenant.
  const parentLink = await prisma.providerParentLink.findFirst({
    where: { parentActorId: actor.id, active: true },
    select: { providerProfileId: true },
  });
  if (parentLink) {
    // The providerProfileId IS the tenantId in this codebase (see schema comments).
    if (parentLink.providerProfileId === tenantId) {
      return {
        mode: "parent_dm",
        scopedToProviderProfileId: parentLink.providerProfileId,
      };
    }
  }

  // Support inbox always resolves to homeowner_dm regardless of sender kind.
  if (endpoint.purpose === "support") {
    return { mode: "homeowner_dm" };
  }

  // First-touch homeowner on an open endpoint.
  if (
    endpoint.purpose === "primary" ||
    endpoint.purpose === "homeowner_intake"
  ) {
    return { mode: "homeowner_dm" };
  }

  // team_internal and other restrictive endpoints reject unknown senders.
  return null;
}

async function reconcileEmailParticipants(
  conversationId: string,
  tenantId: string,
  addresses: string[],
  existingActorIds: string[],
): Promise<void> {
  for (const raw of addresses) {
    let addr: string;
    try {
      addr = normalizeEmail(raw);
    } catch {
      continue;
    }

    const existing = await findActorByEmail(addr);
    if (!existing) continue;
    if (existingActorIds.includes(existing.id)) continue;

    await prisma.conversationParticipant.create({
      data: {
        conversationId,
        actorId: existing.id,
        role: actorKindToParticipantRole(existing.kind),
        email: addr,
      },
    });
    existingActorIds.push(existing.id);
  }
}

// Derive the sender's participant role from the conversation mode.
// Used when adding the inbound sender as a participant; their role is
// established by the mode, not their actor kind. A provider from tenant A
// texting tenant B is a homeowner in tenant B's context.
function senderRoleFromMode(mode: ConversationMode): ParticipantRole {
  switch (mode) {
    case "provider_dm":
      return "provider";
    case "homeowner_dm":
      return "homeowner";
    case "crew_dm":
      return "crew";
    case "parent_dm":
      return "parent";
    case "customer_group":
      return "homeowner";
    case "team_group":
      return "crew";
  }
}

// Group exception: the tenant's own provider who texts a customer_group or
// team_group is a provider participant, not a homeowner/crew. Tenant mismatch
// still falls back to senderRoleFromMode so a provider from tenant A texting
// tenant B's group is a homeowner there.
function participantRoleForSender(
  actor: ActorRow,
  mode: ConversationMode,
  tenantId: string,
): ParticipantRole {
  if (
    actor.kind === "provider" &&
    actor.tenantId === tenantId &&
    (mode === "customer_group" || mode === "team_group")
  ) {
    return "provider";
  }
  return senderRoleFromMode(mode);
}

// Used only for non-sender participants added during email reconciliation,
// where actor.kind is the best available signal.
function actorKindToParticipantRole(kind: ActorKind): ParticipantRole {
  switch (kind) {
    case "provider":
      return "provider";
    case "homeowner":
      return "homeowner";
    case "crew":
      return "crew";
    case "parent":
      return "parent";
    case "ai":
      return "ai";
  }
}
