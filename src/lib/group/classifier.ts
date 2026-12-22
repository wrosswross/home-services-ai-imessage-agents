// Group concierge: should-I-speak classifier.
//
// Decides whether Village should reply to an inbound group message,
// stay silent, or drop a tapback reaction. Mode-aware: customer_group
// owns the book even when humans talk to each other; team_group treats
// crew status as operational. Ported from the old app's
// group-classifier.ts with these adaptations:
//   - Uses callClaude + CLAUDE_HAIKU instead of createMessageWithRetry.
//   - ReactionType is a local alias (no import from the old blooio lib).
//   - GroupHistoryMessage is a minimal local type (no chat-memory import).

import type { ConversationMode } from "@prisma/client";

import { callClaude, CLAUDE_HAIKU } from "@/lib/claude";
import { logger } from "@/lib/logger";
import type { Ctx } from "@/lib/resolver";

// ─── Public types ─────────────────────────────────────────────────────────────

export type ReactionType = "love" | "like" | "laugh" | "emphasize";

export type GroupAddressMode = "named" | "implicit" | "command" | "silent";

export type GroupReactionCandidate = {
  type: ReactionType;
  reason: string;
};

export type IntroducedThirdParty = {
  trade: string | null;
  name: string | null;
  role: "provider_interview" | "provider_followup" | null;
};

export type GroupClassifierDecision = {
  speak: boolean;
  addressMode: GroupAddressMode;
  reason: string;
  continuesActiveLead: boolean;
  introducedThirdParty: IntroducedThirdParty | null;
  reactionCandidate: GroupReactionCandidate | null;
};

export type GroupHistoryMessage = {
  role: "user" | "assistant";
  content: string;
  senderName?: string | null;
  senderPhone?: string;
  createdAt: Date;
};

export type GroupClassifierInput = {
  text: string;
  groupSize: number;
  participantNames: string[];
  recentMessages: GroupHistoryMessage[];
  /** ms since the bot last sent a textual reply in this group, or null. */
  msSinceLastBotReply: number | null;
  /** ms since the bot last sent a reaction in this group, or null. */
  msSinceLastReaction: number | null;
  reactionsDisabled: boolean;
};

/** Detected when the inbound is purely "village quiet" / "village come back". */
export type GroupCommand = "quiet" | "come_back" | null;

// ─── Regex fast paths ─────────────────────────────────────────────────────────

// Direct address patterns: "village", "@village", "hey village" etc.
const NAME_REGEX =
  /(?:^|[,\-:!?]\s*|@|\b(?:hey|yo|ok|so|hi|hello|sup)\s+)@?village\b/i;

const QUIET_REGEX = /\bvillage\s+(?:quiet|hush|shush|stop|stand down)\b/i;
const COMEBACK_REGEX = /\bvillage\s+(?:come\s*back|wake\s*up|return)\b/i;

const INTRO_PATTERNS: Array<{ regex: RegExp }> = [
  {
    regex:
      /\b(?:this\s+is|meet|introducing|i'?m\s+adding|i\s+added|joined\s+by)\s+([\w']+)\s+(?:,\s*)?(?:the|our|my)?\s*(plumber|electrician|roofer|cleaner|handyman|painter|hvac\s*tech|hvac|landscaper|mover|carpenter|locksmith|tile\s*guy|tile\s*pro|general\s*contractor|gc|contractor|chef|nanny|babysitter|dog\s*walker|housekeeper)\b/i,
  },
  {
    regex:
      /\b([\w']+)\s+is\s+(?:on|in|joining)\s+(?:this|the)\s+(?:thread|chat|group)\b/i,
  },
  {
    regex:
      /\bany\s+questions\s+for\s+(?:him|her|them|the\s+pro|the\s+plumber|the\s+electrician|the\s+roofer|the\s+contractor)\b/i,
  },
];

const TRADE_KEYWORDS_FROM_INTRO = new Map<string, string>([
  ["plumber", "plumbing"],
  ["electrician", "electrical"],
  ["roofer", "roofing"],
  ["cleaner", "cleaning"],
  ["housekeeper", "cleaning"],
  ["handyman", "handyman"],
  ["painter", "painting"],
  ["hvac", "hvac"],
  ["hvac tech", "hvac"],
  ["landscaper", "landscaping"],
  ["mover", "moving"],
  ["carpenter", "carpentry"],
  ["locksmith", "locksmith"],
  ["tile guy", "tile"],
  ["tile pro", "tile"],
  ["contractor", "general contractor"],
  ["gc", "general contractor"],
  ["general contractor", "general contractor"],
  ["chef", "chef"],
  ["nanny", "childcare"],
  ["babysitter", "childcare"],
  ["dog walker", "dog walking"],
]);

function detectIntroPattern(text: string): IntroducedThirdParty | null {
  for (const { regex } of INTRO_PATTERNS) {
    const match = text.match(regex);
    if (!match) continue;
    const name = match[1] ? String(match[1]).trim() : null;
    const tradeRaw = match[2] ? String(match[2]).toLowerCase().trim() : null;
    const trade = tradeRaw
      ? TRADE_KEYWORDS_FROM_INTRO.get(tradeRaw) ?? tradeRaw
      : null;
    return { name, trade, role: "provider_interview" };
  }
  return null;
}

export function detectGroupCommand(text: string): GroupCommand {
  const trimmed = text.trim();
  if (QUIET_REGEX.test(trimmed)) return "quiet";
  if (COMEBACK_REGEX.test(trimmed)) return "come_back";
  return null;
}

export function hasExplicitVillageMention(text: string): boolean {
  return NAME_REGEX.test(text);
}

/** Village's last spoken turn asked something. Any reply should reach the agent. */
export function villageHasOpenQuestion(recentMessages: GroupHistoryMessage[]): boolean {
  const lastVillage = [...recentMessages]
    .reverse()
    .find((m) => m.role === "assistant");
  return Boolean(lastVillage?.content.includes("?"));
}

// ─── Cooldown rules ───────────────────────────────────────────────────────────
//
// Hard cooldown (15s): catches duplicate webhooks and rapid-fire ack noise.
// Soft cooldown (15s–45s): suppresses small-talk but lets clear continuation
// requests through. After 45s, no cooldown. LLM classifier decides.
// Explicit name address bypasses cooldown entirely.

const COOLDOWN_HARD_MS = 15_000;
const COOLDOWN_SOFT_MS = 45_000;

const CONTINUATION_HINTS = [
  "lmk",
  "let me know",
  "thoughts",
  "any ideas",
  "any tips",
  "any advice",
  "what about",
  "what do you",
  "what would you",
  "your take",
  "hot take",
  "what should",
  "should we",
  "should i",
  "would you",
  "do you think",
  "any other",
  "anything else",
];

function looksLikeContinuationRequest(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.endsWith("?")) return true;
  const lower = trimmed.toLowerCase();
  return CONTINUATION_HINTS.some((hint) => lower.includes(hint));
}

function isCooldownActive(input: GroupClassifierInput): boolean {
  const ms = input.msSinceLastBotReply;
  if (ms === null) return false;
  if (ms < COOLDOWN_HARD_MS) return true;
  if (ms >= COOLDOWN_SOFT_MS) return false;
  return !looksLikeContinuationRequest(input.text);
}

// ─── LLM classifier ───────────────────────────────────────────────────────────

const SURFACE_CUSTOMER_GROUP = `This is a customer + provider group. Village is the front desk and the provider is usually in the room. Speaking means confirm the book, lock a time the provider just gave, answer the customer, or ask the provider one question here. Village drafts quotes for the provider's approval; invoices stay in the provider's private thread.`;

const SURFACE_TEAM_GROUP = `This is a crew ops thread, not a household chat. Crew status and job coordination are the point.
"otw to Maya", "here at Elm", "done at the Smiths", "heading to the 2pm" are speak.
Do not treat those as family arrival small talk.`;

const SURFACE_DEFAULT = `This is a group chat Village helps coordinate. Prefer silent for social chat. Speak for unresolved service work.`;

export function buildGroupClassifierPrompt(mode: ConversationMode): string {
  const surface =
    mode === "customer_group"
      ? SURFACE_CUSTOMER_GROUP
      : mode === "team_group"
        ? SURFACE_TEAM_GROUP
        : SURFACE_DEFAULT;

  return `You decide whether Village should speak in a group chat.

Village is the front desk for this business, not a guest waiting to be invited. Default silent for social chat. Speak when there is unresolved work Village can actually advance.

${surface}

You will be given the conversation mode, the latest inbound message, the last several group messages with speaker labels, the group size, and named participants.

Output a single JSON object with these fields. Output ONLY the JSON, no markdown fences.

{
  "speak": boolean,
  "addressMode": "named" | "implicit" | "command" | "silent",
  "reason": string,
  "continuesActiveLead": boolean,
  "introducedThirdParty": null | { "trade": string | null, "name": string | null, "role": "provider_interview" | "provider_followup" },
  "reactionCandidate": null | { "type": "love" | "like" | "laugh" | "emphasize", "reason": string }
}

DECISION RULES:
- speak: true when any of these are true: (a) Village is named, (b) someone asks for service help nobody has answered, (c) a third-party pro is introduced, (d) the inbound confirms or changes an existing booking (time, arrival window, still on, what time to expect), including the provider stating a time they can do ("I can make 1pm work", "Wednesday at 2 works"), (e) new work was just agreed and nothing is persisted, (f) a time, price, or scope is still unsigned, (g) job-day status the crew or customer just reported, or (h) it is any kind of reply to something Village just asked. Replies are rarely the word "yes". Treat "if you can", "that works", "we'll be here", "can you check", and similar as continuation.
- Addressing another human by name does NOT make this silent if the content is Village-owned work. Humans talk to each other about the job. Village still owns the book.
- speak: false when there is no Village-owned next step: social chat, jokes, thanks with no open work, peer-to-peer money (Venmo, Zelle, cash tip between humans), or a question only the named human can answer (a personal errand, "can you grab milk").
- continuesActiveLead: true when this message clearly extends an active service project already open in the thread.
- introducedThirdParty: ONLY set when the message clearly brings a SERVICE PROVIDER (a paid contractor, vendor, or trades pro) into the chat. FRIEND / FAMILY / ROOMMATE introductions are NOT providers and MUST be set to null. When uncertain, set null.
- reactionCandidate: only set when speak is false AND a tapback is appropriate. Allowed types are "love" | "like" | "laugh" | "emphasize". NEVER use "dislike" or "question"; they read as judgmental in groups.

When the input notes \`reactionsDisabled: true\`, ALWAYS set reactionCandidate to null.`;
}

function renderInputForLLM(
  input: GroupClassifierInput,
  mode: ConversationMode,
): string {
  const parts: string[] = [];
  parts.push(`Conversation mode: ${mode}`);
  parts.push(`Group size: ${input.groupSize}`);
  if (input.participantNames.length > 0) {
    parts.push(`Named participants: ${input.participantNames.join(", ")}`);
  }
  if (input.msSinceLastBotReply !== null) {
    parts.push(`ms since last bot reply: ${input.msSinceLastBotReply.toString()}`);
  }
  if (input.msSinceLastReaction !== null) {
    parts.push(`ms since last reaction: ${input.msSinceLastReaction.toString()}`);
  }
  parts.push(`reactionsDisabled: ${input.reactionsDisabled ? "true" : "false"}`);

  if (input.recentMessages.length > 0) {
    const transcript = input.recentMessages
      .slice(-8)
      .map((m) => {
        const who =
          m.role === "assistant"
            ? "Village"
            : m.senderName?.trim() || m.senderPhone || "unknown";
        return `${who}: ${m.content}`;
      })
      .join("\n");
    parts.push(`Recent transcript (oldest-first):\n${transcript}`);
  }

  parts.push(`---\nLatest inbound: ${input.text}`);
  return parts.join("\n\n");
}

const ALLOWED_REACTION_TYPES = new Set<ReactionType>([
  "love",
  "like",
  "laugh",
  "emphasize",
]);

function coerceDecision(
  raw: unknown,
  reactionsDisabled: boolean,
): GroupClassifierDecision {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;

  const speak = obj.speak === true;
  const addressModeRaw = typeof obj.addressMode === "string" ? obj.addressMode : "silent";
  const addressMode: GroupAddressMode = (
    ["named", "implicit", "command", "silent"] as const
  ).includes(addressModeRaw as GroupAddressMode)
    ? (addressModeRaw as GroupAddressMode)
    : "silent";
  const reason = typeof obj.reason === "string" ? obj.reason : "";
  const continuesActiveLead = obj.continuesActiveLead === true;

  let introducedThirdParty: IntroducedThirdParty | null = null;
  if (obj.introducedThirdParty && typeof obj.introducedThirdParty === "object") {
    const t = obj.introducedThirdParty as Record<string, unknown>;
    const role = t.role;
    introducedThirdParty = {
      trade: typeof t.trade === "string" ? t.trade : null,
      name: typeof t.name === "string" ? t.name : null,
      role:
        role === "provider_interview" || role === "provider_followup"
          ? role
          : null,
    };
  }

  let reactionCandidate: GroupReactionCandidate | null = null;
  if (!reactionsDisabled && obj.reactionCandidate && typeof obj.reactionCandidate === "object") {
    const r = obj.reactionCandidate as Record<string, unknown>;
    const t = r.type;
    if (typeof t === "string" && ALLOWED_REACTION_TYPES.has(t as ReactionType)) {
      reactionCandidate = {
        type: t as ReactionType,
        reason: typeof r.reason === "string" ? r.reason : "",
      };
    }
  }

  return { speak, addressMode, reason, continuesActiveLead, introducedThirdParty, reactionCandidate };
}

/**
 * Run the should-I-speak classifier for a group message.
 *
 * Returns a deterministic-style decision. On LLM failure, callers receive a
 * conservative `silent` decision. The group is never spammed on error.
 */
export async function classifyGroupInbound(
  input: GroupClassifierInput,
  ctx: Ctx,
): Promise<GroupClassifierDecision> {
  // 1. Regex fast paths: bypass cooldown for explicit address and commands.
  const cmd = detectGroupCommand(input.text);
  if (cmd) {
    return {
      speak: true,
      addressMode: "command",
      reason: `command:${cmd}`,
      continuesActiveLead: false,
      introducedThirdParty: null,
      reactionCandidate: null,
    };
  }

  if (hasExplicitVillageMention(input.text)) {
    const intro = detectIntroPattern(input.text);
    return {
      speak: true,
      addressMode: "named",
      reason: "explicit_name_match",
      continuesActiveLead: false,
      introducedThirdParty: intro,
      reactionCandidate: null,
    };
  }

  // Intro patterns can fire even without "village": "this is Mike the plumber"
  // is implicitly addressed to the bot.
  const intro = detectIntroPattern(input.text);
  if (intro) {
    return {
      speak: true,
      addressMode: "implicit",
      reason: "intro_pattern_match",
      continuesActiveLead: false,
      introducedThirdParty: intro,
      reactionCandidate: null,
    };
  }

  // Village asked something. Do not let cooldown or a "short fragment" heuristic
  // swallow the reply. The agent judges what the reply means.
  if (villageHasOpenQuestion(input.recentMessages)) {
    return {
      speak: true,
      addressMode: "implicit",
      reason: "reply_to_village_question",
      continuesActiveLead: true,
      introducedThirdParty: null,
      reactionCandidate: null,
    };
  }

  // 2. Cooldown: drop unsolicited messages without spending an LLM call.
  if (isCooldownActive(input)) {
    return {
      speak: false,
      addressMode: "silent",
      reason: "cooldown_active",
      continuesActiveLead: false,
      introducedThirdParty: null,
      reactionCandidate: null,
    };
  }

  // 3. LLM classifier for the ambiguous case.
  try {
    const response = await callClaude({
      model: CLAUDE_HAIKU,
      system: buildGroupClassifierPrompt(ctx.mode),
      messages: [{ role: "user", content: renderInputForLLM(input, ctx.mode) }],
      ctx,
      purpose: "classifier",
      maxTokens: 290,
    });

    const raw = response.content?.trim() ?? "";
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Peel off markdown fences if the model wrapped the JSON despite instructions.
      const stripped = raw
        .replace(/^```json/i, "")
        .replace(/^```/, "")
        .replace(/```$/, "")
        .trim();
      try {
        parsed = JSON.parse(stripped);
      } catch {
        parsed = null;
      }
    }
    return coerceDecision(parsed, input.reactionsDisabled);
  } catch (err) {
    logger.warn("group_classifier.llm_error", {
      conversationId: ctx.conversationId,
      tenantId: ctx.tenantId,
      err: err instanceof Error ? err.message : String(err),
    });
    return {
      speak: false,
      addressMode: "silent",
      reason: "llm_error",
      continuesActiveLead: false,
      introducedThirdParty: null,
      reactionCandidate: null,
    };
  }
}
