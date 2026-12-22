// The homepage asks owners to text "...I run a home service business and want
// my free lead form." That text gets the form, not the general Village pitch:
// they asked for one thing, so the reply hands them exactly that.

import { CLAUDE_CONNECTOR_URL } from "@/lib/constants";
import {
  FOUNDER_CHAT_OFFER,
  FOUNDER_EXIT_DETAILS_QUESTION,
} from "@/lib/first-session/founder-handoff";
import {
  isSamePollTitle,
  parsePollVoteText,
} from "@/lib/first-session/poll-vote-text";

/** True when a first text asks for the free lead form (any wording, any trade). */
export function isLeadFormRequest(body: string): boolean {
  const text = body.toLowerCase().replace(/[’']/g, "'");
  // \b only knows ASCII letters, so Spanish and Russian use Unicode letter checks.
  return (
    /\b(lead|quote|contact|customer) form\b/.test(text) ||
    // The homepage's text: "...I run a home service business and want to get set up."
    /\bwant to get set up\b/.test(text) ||
    /\bquiero empezar\b/.test(text) ||
    /хочу (начать|подключиться)/u.test(text) ||
    /(^|[^\p{L}])(formulario|форм[уаы])([^\p{L}]|$)/u.test(text)
  );
}

export const LEAD_FORM_WELCOME =
  "Welcome to Village! :) We're former home service owners, and we help pros like you answer every lead fast and build a business worth more.";

/**
 * Where the website form builder lives. The public marketing domain, not
 * VILLAGE_APP_URL, which is for server-to-server calls and may be a deploy URL.
 */
export function leadFormBuilderUrl(appUrl: string | undefined): string {
  const base = (appUrl ?? "https://village.example.com").replace(/\/+$/, "");
  return `${base}/lead-form`;
}

export function leadFormReply(appUrl: string | undefined): string {
  return (
    "Here's your free lead form. Drop in your website and it builds itself in your colors in about a minute: " +
    leadFormBuilderUrl(appUrl) +
    " Any questions, just text me here."
  );
}

/**
 * The homepage's "...I run a service business and want to learn more." It
 * isn't asking for the form, so the reply offers the ways to start.
 */
export function isLearnMoreRequest(body: string): boolean {
  const text = body.toLowerCase().replace(/[’']/g, "'");
  return (
    /\bwant to learn more\b/.test(text) ||
    /\bquiero saber m[aá]s\b/.test(text) ||
    /хочу узнать больше/u.test(text)
  );
}


export type HomepagePath = "leads" | "claude" | "organized" | "exit" | "chat";

/** The "What would help most right now?" poll after the homepage text, in order. */
export const HOMEPAGE_PATH_OPTIONS: ReadonlyArray<{ id: HomepagePath; label: string }> = [
  { id: "leads", label: "Answer leads in under a minute" },
  { id: "claude", label: "Use Village inside Claude" },
  { id: "organized", label: "Get organized: quotes, schedule, crew" },
  { id: "exit", label: "Get exit ready" },
  { id: "chat", label: "Just curious, want to chat" },
];

export const HOMEPAGE_PATH_TITLE = "What would help most right now?";

/** Phones without iMessage polls get the same choices as a numbered text. */
export function homepagePathFallbackText(): string {
  return [
    `${HOMEPAGE_PATH_TITLE} Reply with a number:`,
    ...HOMEPAGE_PATH_OPTIONS.map((o, i) => `${i + 1}. ${o.label}`),
  ].join("\n");
}

/**
 * Their pick from a poll vote ("Get exit ready"), iMessage's text copy of a
 * vote (`Voted "Get exit ready" in What would help most right now?`), or a
 * number ("4"), else null. A multi-pick vote takes the first listed option.
 */
export function parseHomepagePath(body: string): HomepagePath | null {
  const vote = parsePollVoteText(body);
  if (vote) {
    if (!isSamePollTitle(vote.title, HOMEPAGE_PATH_TITLE)) return null;
    const picked = vote.picked.toLowerCase();
    const hits = HOMEPAGE_PATH_OPTIONS.map((o) => ({
      id: o.id,
      at: picked.indexOf(o.label.toLowerCase()),
    })).filter((hit) => hit.at >= 0);
    hits.sort((a, b) => a.at - b.at);
    return hits[0]?.id ?? null;
  }
  const text = body.trim().toLowerCase().replace(/[.!)]+$/, "");
  const n = Number.parseInt(text, 10);
  if (String(n) === text && n >= 1 && n <= HOMEPAGE_PATH_OPTIONS.length) {
    return HOMEPAGE_PATH_OPTIONS[n - 1]!.id;
  }
  return HOMEPAGE_PATH_OPTIONS.find((o) => o.label.toLowerCase() === text)?.id ?? null;
}

/**
 * A repeat of the homepage poll after they already picked: iMessage's text
 * copy of a re-vote, or the bare option label Blooio's poll.voted sends. These
 * change nothing, so they get no reply.
 */
export function isHomepagePollEcho(body: string): boolean {
  const vote = parsePollVoteText(body);
  if (vote) return isSamePollTitle(vote.title, HOMEPAGE_PATH_TITLE);
  const text = body.trim().toLowerCase();
  return HOMEPAGE_PATH_OPTIONS.some((o) => o.label.toLowerCase() === text);
}

/** What we text back for each pick. Exit and chat lead to a group text with the founder. */
export const HOMEPAGE_PATH_REPLY: Record<HomepagePath, string> = {
  leads: `${leadFormReply(undefined)}`,
  // Straight to Village's listing in Claude's directory. New owners can set up
  // their business and sign up inside Claude, so no account step first. The
  // question keeps the thread going (sent the link alone, and the lead
  // never heard from us again).
  claude: `Here's Village in Claude: ${CLAUDE_CONNECTOR_URL} Tap Connect. If you're new, Claude sets up your business with you and you sign up with your cell right there. What kind of work do you do?`,
  organized:
    "Let's try it. Tell me about a job you have coming up and what you'd charge, and I'll put a sample quote together. Nothing goes to a customer.",
  exit: FOUNDER_EXIT_DETAILS_QUESTION,
  chat: FOUNDER_CHAT_OFFER,
};
