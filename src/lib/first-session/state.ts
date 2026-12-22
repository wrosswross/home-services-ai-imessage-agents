// Pending first-session role lives in ConversationContext.collectedFacts,
// same write pattern as group setup (`__group_setup_state`).

import { prisma } from "@/lib/prisma";

export const FIRST_SESSION_FACT_KEY = "__first_session";
export const FIRST_SESSION_POLL_FACT_KEY = "__first_session_poll_id";

/**
 * prospect = cold provider after the pitch; their texts go to the prospect agent.
 * awaiting_join_trade = texted JOIN; the next text is their trade.
 * awaiting_join_business = JOIN asked "What's your business called?"; the next
 * text is the name.
 * awaiting_path = the homepage "learn more" text got the "What would help most"
 * poll; the next text is their pick (poll vote, a number, or free text).
 * awaiting_exit_details = picked "Get exit ready"; the next text (business
 * name and trade) opens the group text with the founder.
 * awaiting_chat_yes = picked "Just curious"; a yes opens the group text with
 * The founder, anything else goes to the prospect agent.
 */
export type FirstSessionFactState =
  | "awaiting_role"
  | "awaiting_join_trade"
  | "awaiting_join_business"
  | "awaiting_path"
  | "awaiting_exit_details"
  | "awaiting_chat_yes"
  | "prospect"
  | "done";

export async function getFirstSessionState(
  conversationId: string,
): Promise<FirstSessionFactState | null> {
  const ctx = await prisma.conversationContext.findUnique({
    where: { conversationId },
    select: { collectedFacts: true },
  });
  const facts = (ctx?.collectedFacts ?? {}) as Record<string, unknown>;
  const state = facts[FIRST_SESSION_FACT_KEY];
  if (
    state === "awaiting_role" ||
    state === "awaiting_join_trade" ||
    state === "awaiting_join_business" ||
    state === "awaiting_path" ||
    state === "awaiting_exit_details" ||
    state === "awaiting_chat_yes" ||
    state === "prospect" ||
    state === "done"
  ) {
    return state;
  }
  return null;
}

async function writeFirstSessionFacts(
  conversationId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const existing = await prisma.conversationContext.findUnique({
    where: { conversationId },
    select: { collectedFacts: true },
  });
  const facts = (existing?.collectedFacts ?? {}) as Record<string, unknown>;
  const updated = { ...facts, ...patch };

  if (existing) {
    await prisma.conversationContext.update({
      where: { conversationId },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      data: { collectedFacts: updated as any },
    });
    return;
  }

  await prisma.conversationContext.create({
    data: {
      conversationId,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      collectedFacts: updated as any,
      pendingAsks: [],
    },
  });
}

export async function writeFirstSessionState(
  conversationId: string,
  state: FirstSessionFactState,
): Promise<void> {
  await writeFirstSessionFacts(conversationId, {
    [FIRST_SESSION_FACT_KEY]: state,
  });
}

// The ad keyword a cold provider texted first ("WASH"). Village reads it on
// /join to tag the new account.
export const FIRST_SESSION_AD_KEYWORD_FACT_KEY = "__first_session_ad_keyword";

/** Ad keyword first text: straight to prospect, keyword kept. One write. */
export async function writeFirstSessionAdKeyword(
  conversationId: string,
  keyword: string,
): Promise<void> {
  await writeFirstSessionFacts(conversationId, {
    [FIRST_SESSION_FACT_KEY]: "prospect",
    [FIRST_SESSION_AD_KEYWORD_FACT_KEY]: keyword,
  });
}

// Set when the "What would help most right now?" poll goes out, so the agent
// is told the thread started with the poll, not the old sample quote pitch.
export const FIRST_SESSION_PATH_ASKED_FACT_KEY = "__first_session_path_asked";

/** The homepage poll went out: wait for a pick, and remember it was asked. */
export async function writeFirstSessionPathAsked(conversationId: string): Promise<void> {
  await writeFirstSessionFacts(conversationId, {
    [FIRST_SESSION_FACT_KEY]: "awaiting_path",
    [FIRST_SESSION_PATH_ASKED_FACT_KEY]: true,
  });
}

// Set when Village opened the thread from the lead form page (name and cell
// typed there), so the agent knows Village texted first.
export const FIRST_SESSION_WEB_START_FACT_KEY = "__first_session_web_start";

export async function writeFirstSessionPollId(
  conversationId: string,
  pollId: string,
): Promise<void> {
  await writeFirstSessionFacts(conversationId, {
    [FIRST_SESSION_POLL_FACT_KEY]: pollId,
  });
}

// Cold provider pitch (carousel + contact card before signup). Provisioning
// reads these so a new provider is not sent the same carousel or card twice.
export const FIRST_SESSION_PITCH_FACT_KEY = "__first_session_provider_pitch";

export type ColdProviderPitchState = {
  carouselSentAt?: string;
  carouselMessageSid?: string | null;
  carouselMessageIds?: string[];
  carouselImageUrls?: string[];
  contactCardSentAt?: string;
  ctaSentAt?: string;
  cardChoice?: string;
};

function readPitch(facts: Record<string, unknown>): ColdProviderPitchState {
  const raw = facts[FIRST_SESSION_PITCH_FACT_KEY];
  return raw && typeof raw === "object" ? (raw as ColdProviderPitchState) : {};
}

export async function getColdProviderPitch(
  conversationId: string,
): Promise<ColdProviderPitchState> {
  const ctx = await prisma.conversationContext.findUnique({
    where: { conversationId },
    select: { collectedFacts: true },
  });
  return readPitch((ctx?.collectedFacts ?? {}) as Record<string, unknown>);
}

export async function writeColdProviderPitch(
  conversationId: string,
  patch: ColdProviderPitchState,
): Promise<void> {
  const current = await getColdProviderPitch(conversationId);
  await writeFirstSessionFacts(conversationId, {
    [FIRST_SESSION_PITCH_FACT_KEY]: { ...current, ...patch },
  });
}

/** The cold pitch whose carousel holds this Blooio message id, if any. */
export async function findColdProviderPitchByMessageId(
  messageId: string,
): Promise<{ conversationId: string; pitch: ColdProviderPitchState } | null> {
  const rows = await prisma.conversationContext.findMany({
    where: {
      OR: [
        {
          collectedFacts: {
            path: [FIRST_SESSION_PITCH_FACT_KEY, "carouselMessageSid"],
            equals: messageId,
          },
        },
        {
          collectedFacts: {
            path: [FIRST_SESSION_PITCH_FACT_KEY, "carouselMessageIds"],
            array_contains: messageId,
          },
        },
      ],
    },
    select: { conversationId: true, collectedFacts: true },
    take: 1,
  });
  const row = rows[0];
  if (!row) return null;
  return {
    conversationId: row.conversationId,
    pitch: readPitch((row.collectedFacts ?? {}) as Record<string, unknown>),
  };
}

// JOIN (sign up by text): the prospect agent skips demos and goes straight to
// the signup link while this is set.
export const FIRST_SESSION_JOIN_FACT_KEY = "__first_session_join";

/** Texted JOIN: wait for their trade, keep JOIN as the keyword for attribution. */
export async function writeFirstSessionJoinStarted(
  conversationId: string,
): Promise<void> {
  await writeFirstSessionFacts(conversationId, {
    [FIRST_SESSION_FACT_KEY]: "awaiting_join_trade",
    [FIRST_SESSION_AD_KEYWORD_FACT_KEY]: "JOIN",
    [FIRST_SESSION_JOIN_FACT_KEY]: true,
  });
}

/**
 * An ad keyword starts the JOIN signup script, keeping the keyword for
 * attribution. A keyword that names a trade skips straight to the business
 * name question.
 */
export async function writeFirstSessionAdJoinStarted(
  conversationId: string,
  keyword: string,
  state: "awaiting_join_trade" | "awaiting_join_business",
): Promise<void> {
  await writeFirstSessionFacts(conversationId, {
    [FIRST_SESSION_FACT_KEY]: state,
    [FIRST_SESSION_AD_KEYWORD_FACT_KEY]: keyword,
    [FIRST_SESSION_JOIN_FACT_KEY]: true,
  });
}

// Set after the role question was re-asked once, so a second unclear reply
// goes to an agent instead of getting the same question a third time.
export const FIRST_SESSION_ROLE_REASKED_FACT_KEY =
  "__first_session_role_reasked";

export async function wasFirstSessionRoleReasked(
  conversationId: string,
): Promise<boolean> {
  const ctx = await prisma.conversationContext.findUnique({
    where: { conversationId },
    select: { collectedFacts: true },
  });
  const facts = (ctx?.collectedFacts ?? {}) as Record<string, unknown>;
  return facts[FIRST_SESSION_ROLE_REASKED_FACT_KEY] === true;
}

export async function writeFirstSessionRoleReasked(
  conversationId: string,
): Promise<void> {
  await writeFirstSessionFacts(conversationId, {
    [FIRST_SESSION_ROLE_REASKED_FACT_KEY]: true,
  });
}

/**
 * How a prospect reached the agent, so it can pick up from the scripted texts
 * already in the thread: JOIN, an ad keyword (WASH, MOW...), or the role
 * question. `sawCards` is false for SMS-only phones, which get a text pitch.
 */
export type FirstSessionEntry = {
  join: boolean;
  adKeyword: string | null;
  sawCards: boolean;
  /** Got the "What would help most right now?" poll first. */
  pathAsked?: boolean;
  /** Typed their name and cell on the lead form; Village texted first. */
  webStart?: boolean;
  /** Filled out Village's own Facebook or Instagram lead form; Village texted first. */
  metaLead?: FirstSessionMetaLead | null;
};

// Set when Village texted first after its own Facebook or Instagram lead
// form: where they came from, their row in /admin/pipeline, and
// what they put on the form, so the agent never asks for it again.
export const FIRST_SESSION_META_LEAD_FACT_KEY = "__first_session_meta_lead";

export type FirstSessionMetaLead = {
  platform: "fb" | "ig";
  adminAccountId: string;
  answers: Array<{ question: string; answer: string }>;
  /**
   * The provider account that also shows this lead on its Leads board, so he works it like any owner. Their customer row is a copy:
   * it never makes the number that provider's customer in comms.
   */
  mirrorProviderProfileId?: string | null;
};

/** The meta lead fact, or null when absent or not the shape Village writes. */
export function readFirstSessionMetaLead(raw: unknown): FirstSessionMetaLead | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.adminAccountId !== "string") return null;
  const answers = Array.isArray(obj.answers)
    ? obj.answers.flatMap((a) => {
        const row = a as { question?: unknown; answer?: unknown } | null;
        return typeof row?.question === "string" && typeof row.answer === "string"
          ? [{ question: row.question, answer: row.answer }]
          : [];
      })
    : [];
  const mirror = obj.mirrorProviderProfileId;
  return {
    platform: obj.platform === "ig" ? "ig" : "fb",
    adminAccountId: obj.adminAccountId,
    answers,
    mirrorProviderProfileId: typeof mirror === "string" && mirror ? mirror : null,
  };
}

export async function getFirstSessionEntry(
  conversationId: string,
): Promise<FirstSessionEntry> {
  const ctx = await prisma.conversationContext.findUnique({
    where: { conversationId },
    select: { collectedFacts: true },
  });
  const facts = (ctx?.collectedFacts ?? {}) as Record<string, unknown>;
  const keyword = facts[FIRST_SESSION_AD_KEYWORD_FACT_KEY];
  return {
    join: facts[FIRST_SESSION_JOIN_FACT_KEY] === true,
    adKeyword: typeof keyword === "string" && keyword ? keyword : null,
    sawCards: Boolean(readPitch(facts).carouselSentAt),
    pathAsked: facts[FIRST_SESSION_PATH_ASKED_FACT_KEY] === true,
    webStart: facts[FIRST_SESSION_WEB_START_FACT_KEY] === true,
    metaLead: readFirstSessionMetaLead(facts[FIRST_SESSION_META_LEAD_FACT_KEY]),
  };
}
