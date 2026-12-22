import { blooioContactSupportsImessage } from "@/lib/channels/blooio/v2-resources";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { prisma } from "@/lib/prisma";
import {
  FIRST_SESSION_FORK_QUESTION,
  FIRST_SESSION_NEED_WORK_SEED,
  FIRST_SESSION_OPTION_HOME_SERVICE,
  FIRST_SESSION_OPTION_NEED_WORK,
  FIRST_SESSION_POLL_TITLE,
  formatFirstSessionForkBubbles,
  formatFirstSessionForkOptions,
  formatFirstSessionForkSms,
} from "@/lib/first-session/copy";
import {
  HOMEPAGE_PATH_OPTIONS,
  HOMEPAGE_PATH_REPLY,
  HOMEPAGE_PATH_TITLE,
  homepagePathFallbackText,
  isHomepagePollEcho,
  isLeadFormRequest,
  isLearnMoreRequest,
  LEAD_FORM_WELCOME,
  leadFormReply,
  parseHomepagePath,
} from "@/lib/first-session/lead-form";
import { type AdKeyword, parseAdKeyword } from "@/lib/first-session/ad-keyword";
import {
  inferFirstSessionRole,
  isPlainTradeAnswer,
  looksLikeQuestion,
} from "@/lib/first-session/intent";
import { parseJoinBusinessName } from "@/lib/first-session/business-name";
import {
  isJoinKeyword,
  JOIN_BUSINESS_NAME_REPLY,
  JOIN_NEXT_QUESTION,
  JOIN_TRADE_SERVICE,
  JOIN_WELCOME_BUBBLES,
  joinOtherServiceName,
  joinTradeBubbles,
  parseJoinTrade,
} from "@/lib/first-session/join";
import {
  FOUNDER_CHAT_INTRO,
  FOUNDER_GROUP_STARTING_CHAT,
  FOUNDER_GROUP_STARTING_EXIT,
  type FounderPath,
  founderExitIntro,
  isFounderChatYes,
} from "@/lib/first-session/founder-handoff";
import { parseFirstSessionReply } from "@/lib/first-session/parse";
import {
  getFirstSessionState,
  wasFirstSessionRoleReasked,
  writeFirstSessionAdJoinStarted,
  writeFirstSessionAdKeyword,
  writeFirstSessionJoinStarted,
  writeFirstSessionPathAsked,
  writeFirstSessionRoleReasked,
  writeFirstSessionState,
} from "@/lib/first-session/state";
import {
  getOrCreateSignupDraft,
  updateSignupDraft,
} from "@/lib/prospect/draft";
import { trackProspectEvent } from "@/lib/prospect/track";

export type FirstSessionHandleInput = {
  conversationId: string;
  mode: string;
  tenantId: string;
  scopedToProviderProfileId: string | null;
  body: string;
  senderPhone?: string;
  /** Blooio protocol of this inbound, when the webhook reported one. */
  senderProtocol?: string | null;
};

export type FirstSessionScriptResult =
  | { action: "skip" }
  /** A repeat of a choice already handled (an iMessage poll re-vote): no reply. */
  | { action: "absorb" }
  | {
      action: "script";
      text: string;
      bubbles?: string[];
      /** Texted a signup keyword (JOIN): heart their message. */
      heart?: true;
    }
  | {
      action: "poll";
      /** Sent as its own bubble before the poll. */
      intro: string;
      title: string;
      options: string[];
      /** Sent instead of the poll if the poll fails. */
      fallbackText: string;
    }
  | {
      /** Carousel + contact card go out first; `text` (signup CTA) is the reply. */
      action: "provider_pitch";
      supportsImessage: boolean;
      text: string;
      /** Bubble before the carousel, when it is not the generic one (ad keywords). */
      intro?: string;
      /** Texted an ad keyword (WASH, MOW, ...): heart their message. */
      heart?: true;
    }
  | { action: "homeowner"; leftover: string }
  /** Cold provider after the pitch: run the prospect agent. */
  | { action: "prospect" }
  | {
      /**
       * Homepage picks 4 and 5: `text` goes to the lead, then Village opens
       * a group text with Avery and posts `intro` there.
       */
      action: "founder_group";
      path: FounderPath;
      text: string;
      intro: string;
      /** Their reply to the exit question, for Avery's email. */
      answer: string | null;
    };

function isHouseIntakeMode(mode: string, tenantId: string): boolean {
  return mode === "homeowner_dm" && tenantId === VILLAGE_HOUSE_TENANT_ID;
}

export function isFirstSessionCandidate(input: {
  mode: string;
  tenantId: string;
  scopedToProviderProfileId: string | null;
}): boolean {
  if (!isHouseIntakeMode(input.mode, input.tenantId)) return false;
  if (input.scopedToProviderProfileId) return false;
  return true;
}

async function loadLinkedProviderProfileId(
  conversationId: string,
): Promise<string | null> {
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: { linkedProviderProfileId: true },
  });
  return conversation?.linkedProviderProfileId ?? null;
}

/**
 * Whether the sender is on iMessage. The inbound's own protocol answers it for
 * free; the Blooio capabilities lookup (a network call of up to 8s on the
 * first-impression path) is only the fallback.
 */
async function senderSupportsImessage(
  input: Pick<FirstSessionHandleInput, "senderPhone" | "senderProtocol">,
): Promise<boolean> {
  const protocol = input.senderProtocol?.trim().toLowerCase();
  if (protocol === "imessage") return true;
  if (protocol === "sms" || protocol === "rcs") return false;
  return input.senderPhone
    ? blooioContactSupportsImessage(input.senderPhone)
    : false;
}

/**
 * "What would help most right now?" (the homepage poll). A business owner who
 * hasn't said what they want gets this instead of a pitch: their pick says
 * where to send them, and 4 and 5 lead to a group text with the founder.
 */
async function homepagePathPoll(
  input: Pick<
    FirstSessionHandleInput,
    "conversationId" | "senderPhone" | "senderProtocol"
  >,
): Promise<FirstSessionScriptResult> {
  await writeFirstSessionPathAsked(input.conversationId);
  if (await senderSupportsImessage(input)) {
    return {
      action: "poll",
      intro: LEAD_FORM_WELCOME,
      title: HOMEPAGE_PATH_TITLE,
      options: HOMEPAGE_PATH_OPTIONS.map((o) => o.label),
      fallbackText: homepagePathFallbackText(),
    };
  }
  const choices = homepagePathFallbackText();
  return {
    action: "script",
    text: `${LEAD_FORM_WELCOME}\n${choices}`,
    bubbles: [LEAD_FORM_WELCOME, choices],
    heart: true,
  };
}

/**
 * Unknown shared-line inbound: SCRIPT, not an agent turn.
 * Groups, provider_dm, crew_dm, attributed 1:1, and non-house tenants skip.
 */
export async function handleFirstSessionInbound(
  input: FirstSessionHandleInput,
): Promise<FirstSessionScriptResult> {
  if (!isFirstSessionCandidate(input)) return { action: "skip" };

  const linkedProviderProfileId = await loadLinkedProviderProfileId(
    input.conversationId,
  );
  if (linkedProviderProfileId) return { action: "skip" };

  const state = await getFirstSessionState(input.conversationId);
  // After the homepage pick, iMessage re-sends each extra poll tap as a text.
  // Answering each one flooded a lead with four replies in a minute.
  const pastHomepagePick =
    state === "prospect" ||
    state === "awaiting_exit_details" ||
    state === "awaiting_chat_yes";
  if (pastHomepagePick && isHomepagePollEcho(input.body)) {
    void trackProspectEvent(input.conversationId, "homepage_poll_revote", {});
    return { action: "absorb" };
  }
  if (state === "prospect") return { action: "prospect" };

  if (state === "awaiting_path") {
    const path = parseHomepagePath(input.body);
    // Exit and chat wait for one more text before the group with the founder.
    // Anything that isn't a pick (a question, a story) goes to the agent.
    const next =
      path === "exit"
        ? "awaiting_exit_details"
        : path === "chat"
          ? "awaiting_chat_yes"
          : "prospect";
    await writeFirstSessionState(input.conversationId, next);
    if (!path) return { action: "prospect" };
    void trackProspectEvent(input.conversationId, "homepage_path_picked", {
      path,
    });
    return { action: "script", text: HOMEPAGE_PATH_REPLY[path] };
  }

  if (state === "awaiting_exit_details") {
    // Whatever they say goes to the founder: he reads a name, a story or a question
    // better than a parser does. Later 1:1 texts go to the prospect agent.
    await writeFirstSessionState(input.conversationId, "prospect");
    const answer = input.body.trim() || null;
    void trackProspectEvent(input.conversationId, "founder_group_requested", {
      path: "exit",
    });
    return {
      action: "founder_group",
      path: "exit",
      text: FOUNDER_GROUP_STARTING_EXIT,
      intro: founderExitIntro(answer),
      answer,
    };
  }

  if (state === "awaiting_chat_yes") {
    await writeFirstSessionState(input.conversationId, "prospect");
    // Not a yes: a question or a story, which the prospect agent answers.
    if (!isFounderChatYes(input.body)) return { action: "prospect" };
    void trackProspectEvent(input.conversationId, "founder_group_requested", {
      path: "chat",
    });
    return {
      action: "founder_group",
      path: "chat",
      text: FOUNDER_GROUP_STARTING_CHAT,
      intro: FOUNDER_CHAT_INTRO,
      answer: null,
    };
  }

  // JOIN works as a first text, mid role question, or after someone picked
  // "need work" by mistake. A prospect already in signup just keeps going.
  const inJoinScript =
    state === "awaiting_join_trade" || state === "awaiting_join_business";
  if (!inJoinScript && isJoinKeyword(input.body)) {
    // JOIN: sign up by text. Welcome, then ask the trade. No pitch carousel.
    void trackProspectEvent(input.conversationId, "first_text_received", {
      ad_keyword: "JOIN",
    });
    await writeFirstSessionJoinStarted(input.conversationId);
    return {
      action: "script",
      text: JOIN_WELCOME_BUBBLES.join("\n"),
      bubbles: JOIN_WELCOME_BUBBLES,
      heart: true,
    };
  }

  if (state === "done") return { action: "skip" };

  if (state === "awaiting_join_trade") {
    const trade = parseJoinTrade(input.body);
    if (!isPlainTradeAnswer(input.body, trade !== "other")) {
      // A question, a homeowner request, a long story: the agent answers it
      // with the thread (welcome + trade question) and gets back to signup.
      // Nothing is saved as a service.
      void trackProspectEvent(input.conversationId, "join_trade_unclear", {});
      await writeFirstSessionState(input.conversationId, "prospect");
      return { action: "prospect" };
    }
    const service =
      trade === "other"
        ? joinOtherServiceName(input.body)
        : JOIN_TRADE_SERVICE[trade];
    if (service && input.senderPhone) {
      const draft = await getOrCreateSignupDraft({
        phoneE164: input.senderPhone,
        conversationId: input.conversationId,
      });
      await updateSignupDraft(draft, { services: [service] });
    }
    void trackProspectEvent(input.conversationId, "join_trade_selected", {
      trade,
    });
    // The bubbles end on "What's your business called?"; the script takes the
    // answer too, so the most common reply never depends on the agent.
    await writeFirstSessionState(
      input.conversationId,
      "awaiting_join_business",
    );
    const bubbles = joinTradeBubbles(trade);
    return { action: "script", text: bubbles.join("\n"), bubbles };
  }

  if (state === "awaiting_join_business") {
    return handleJoinBusinessName(input);
  }

  if (state === null) {
    const ad = parseAdKeyword(input.body);
    const learnMore = !ad && isLearnMoreRequest(input.body);
    const leadForm = !ad && !learnMore && isLeadFormRequest(input.body);
    // One first_text_received per person: the homepage texts used to log a
    // second, keyword-tagged copy, which double-counted them in PostHog.
    void trackProspectEvent(input.conversationId, "first_text_received", {
      ad_keyword:
        ad?.keyword ?? (learnMore ? "LEARN_MORE" : leadForm ? "LEAD_FORM" : null),
    });
    if (ad) return startAdKeyword(input, ad);
    if (learnMore) {
      // They asked to learn more, so ask what they want instead of pitching.
      return homepagePathPoll(input);
    }
    if (leadForm) {
      // Follow-up texts go to the prospect agent, which can answer questions.
      // The LEAD_FORM marker tells it they came for the form, not a pitch.
      await writeFirstSessionAdKeyword(input.conversationId, "LEAD_FORM");
      const reply = leadFormReply(undefined);
      return {
        action: "script",
        text: `${LEAD_FORM_WELCOME}\n${reply}`,
        bubbles: [LEAD_FORM_WELCOME, reply],
        heart: true,
      };
    }
    // A first text that already says which side they're on skips the role
    // question: "I need my gutters cleaned" goes to the homeowner agent,
    // "I run a lawn business" gets the pitch (or the agent, if they asked
    // something the pitch wouldn't answer).
    const inferred = inferFirstSessionRole(input.body);
    if (inferred === "need_work") {
      await writeFirstSessionState(input.conversationId, "done");
      return { action: "homeowner", leftover: input.body };
    }
    if (inferred === "home_service") {
      if (looksLikeQuestion(input.body)) {
        await writeFirstSessionState(input.conversationId, "prospect");
        return { action: "prospect" };
      }
      return homepagePathPoll(input);
    }
    await writeFirstSessionState(input.conversationId, "awaiting_role");
    if (input.senderPhone) {
      const imessage = await senderSupportsImessage(input);
      if (imessage) {
        return {
          action: "poll",
          intro: FIRST_SESSION_FORK_QUESTION,
          title: FIRST_SESSION_POLL_TITLE,
          fallbackText: formatFirstSessionForkOptions(),
          options: [
            FIRST_SESSION_OPTION_HOME_SERVICE,
            FIRST_SESSION_OPTION_NEED_WORK,
          ],
        };
      }
    }
    return {
      action: "script",
      text: formatFirstSessionForkSms(),
      bubbles: formatFirstSessionForkBubbles(),
    };
  }

  // An ad keyword answering the role question ("hi", role question, then
  // "WASH" from the ad) is a provider. Without this it read as unclear, got
  // the question again, then went to the homeowner agent.
  const adMidRole = parseAdKeyword(input.body);
  if (adMidRole) return startAdKeyword(input, adMidRole);

  const parsed = await resolveRoleReply(input);
  if (parsed.kind === "reask") {
    return {
      action: "script",
      text: formatFirstSessionForkSms(),
      bubbles: formatFirstSessionForkBubbles(),
    };
  }
  if (parsed.kind === "prospect_agent") {
    // They run a business and asked something. The agent answers it from the
    // thread instead of a canned pitch that would skip the question.
    void trackProspectEvent(
      input.conversationId,
      "first_session_role_selected",
      {
        role: "home_service",
        via: "free_text",
      },
    );
    await writeFirstSessionState(input.conversationId, "prospect");
    return { action: "prospect" };
  }

  void trackProspectEvent(input.conversationId, "first_session_role_selected", {
    role: parsed.role,
  });

  if (parsed.role === "home_service") return homepagePathPoll(input);

  await writeFirstSessionState(input.conversationId, "done");

  return {
    action: "homeowner",
    leftover: parsed.leftover.trim() || FIRST_SESSION_NEED_WORK_SEED,
  };
}

/**
 * Texted an ad keyword: they run a business, and the ad page promised Vinny
 * sets it up over text. So the reply starts that setup (the JOIN script), with
 * the trade filled in when the keyword names one. No pitch, no question about
 * what they want: the ad already said.
 */
async function startAdKeyword(
  input: FirstSessionHandleInput,
  ad: AdKeyword,
): Promise<FirstSessionScriptResult> {
  if (!ad.trade) {
    await writeFirstSessionAdJoinStarted(
      input.conversationId,
      ad.keyword,
      "awaiting_join_trade",
    );
    return {
      action: "script",
      text: JOIN_WELCOME_BUBBLES.join("\n"),
      bubbles: JOIN_WELCOME_BUBBLES,
      heart: true,
    };
  }
  if (ad.service && input.senderPhone) {
    const draft = await getOrCreateSignupDraft({
      phoneE164: input.senderPhone,
      conversationId: input.conversationId,
    });
    await updateSignupDraft(draft, { services: [ad.service] });
  }
  await writeFirstSessionAdJoinStarted(
    input.conversationId,
    ad.keyword,
    "awaiting_join_business",
  );
  const bubbles = [JOIN_WELCOME_BUBBLES[0]!, ...joinTradeBubbles(ad.trade)];
  return { action: "script", text: bubbles.join("\n"), bubbles, heart: true };
}

/**
 * The reply to "What's your business called?". A name is saved and answered
 * by script; anything else (a question, "don't have one yet", a story) goes to
 * the prospect agent, which already knows the name is the missing detail.
 */
async function handleJoinBusinessName(
  input: FirstSessionHandleInput,
): Promise<FirstSessionScriptResult> {
  if (isJoinKeyword(input.body)) {
    // Texted JOIN again: they're already signing up, ask the question again.
    return { action: "script", text: JOIN_NEXT_QUESTION };
  }

  const businessName = parseJoinBusinessName(input.body);
  if (!businessName) {
    void trackProspectEvent(input.conversationId, "join_business_unclear", {});
    await writeFirstSessionState(input.conversationId, "prospect");
    return { action: "prospect" };
  }

  if (input.senderPhone) {
    const draft = await getOrCreateSignupDraft({
      phoneE164: input.senderPhone,
      conversationId: input.conversationId,
    });
    await updateSignupDraft(draft, { businessName });
  }
  void trackProspectEvent(input.conversationId, "join_business_named", {});
  // From here the prospect agent runs, in fast-signup mode.
  await writeFirstSessionState(input.conversationId, "prospect");
  return { action: "script", text: JOIN_BUSINESS_NAME_REPLY };
}

type RoleReply =
  | { kind: "choice"; role: "home_service" | "need_work"; leftover: string }
  | { kind: "prospect_agent" }
  | { kind: "reask" };

/**
 * The reply to "Are you a home service provider, or do you need work at your
 * house?". Taps and yes/no go through the parser. Free text that says which
 * side they're on goes to that side's agent. Anything else gets the question
 * once more; after that the homeowner agent (the shared line's default) takes
 * it with the thread, so nobody gets the same question three times.
 */
async function resolveRoleReply(
  input: FirstSessionHandleInput,
): Promise<RoleReply> {
  const parsed = parseFirstSessionReply(input.body);
  if (parsed.kind === "choice") return parsed;

  const inferred = inferFirstSessionRole(input.body);
  if (inferred === "home_service") {
    return looksLikeQuestion(input.body)
      ? { kind: "prospect_agent" }
      : { kind: "choice", role: "home_service", leftover: input.body };
  }
  if (inferred === "need_work") {
    return { kind: "choice", role: "need_work", leftover: input.body };
  }

  if (!(await wasFirstSessionRoleReasked(input.conversationId))) {
    await writeFirstSessionRoleReasked(input.conversationId);
    return { kind: "reask" };
  }
  return { kind: "choice", role: "need_work", leftover: input.body };
}
