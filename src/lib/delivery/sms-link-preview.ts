/**
 * Format outbound SMS so iOS can unfurl Open Graph previews.
 *
 * iOS reliably shows rich link cards when the URL is alone in a message.
 * Putting the URL inline with caption text (or words after the URL) suppresses
 * the preview. Callers should send caption first, then a URL-only follow-up.
 */

import { SEND_QUEUED_MARKER } from "@/lib/sending/send-markers";
import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import type { BlooioSendMessageResult } from "@/lib/channels/blooio/client";
import { STOREFRONT_BASE_URL } from "@/lib/provider/storefront-url";
import { env } from "@/lib/env";
import { localizeProviderCopy } from "@/lib/locale/localize-provider-copy";
import { PROVIDER_PREVIEW_ATTACHED_MARKER } from "@/lib/tools/provider/document-create-result";

/** Hosts we treat as Village public pages (quotes, invoices, storefront). */
function villageHosts(): string[] {
  const hosts = new Set<string>();
  for (const raw of [STOREFRONT_BASE_URL, env.VILLAGE_APP_URL, env.APP_URL, "https://village.example.com"]) {
    if (!raw) continue;
    try {
      hosts.add(new URL(raw).host.toLowerCase());
    } catch {
      // ignore invalid
    }
  }
  return [...hosts];
}

const PUBLIC_PATH =
  /\/(?:quotes|invoices|reviews|s)\/[A-Za-z0-9._~-]+/i;

/** Match http(s) URLs that point at Village public quote/invoice/storefront pages. */
export function extractPublicVillageUrls(text: string): string[] {
  const hosts = villageHosts();
  const found: string[] = [];
  const re = /https?:\/\/[^\s<>"')\]]+/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    let url = m[0]!;
    // Trim trailing punctuation commonly glued onto SMS URLs.
    url = url.replace(/[.,;:!?]+$/g, "");
    try {
      const parsed = new URL(url);
      if (!hosts.includes(parsed.host.toLowerCase())) continue;
      if (!PUBLIC_PATH.test(parsed.pathname)) continue;
      if (!found.includes(url)) found.push(url);
    } catch {
      // skip
    }
  }
  return found;
}

export type CaptionAndUrl = {
  caption: string;
  url: string;
};

/** Any http(s) URL in a freeform SMS body (Google/Yelp review links included). */
export function extractHttpUrls(text: string): string[] {
  const found: string[] = [];
  const re = /https?:\/\/[^\s<>"')\]]+/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const url = m[0]!.replace(/[.,;:!?]+$/g, "");
    try {
      new URL(url);
      if (!found.includes(url)) found.push(url);
    } catch {
      // skip
    }
  }
  return found;
}

/**
 * If the body contains exactly one URL, split into caption + url so iOS can
 * unfurl the link in its own bubble. Prefers a Village public URL when both
 * a Village page and another host appear (should be rare).
 */
export function splitCaptionAndUrl(text: string): CaptionAndUrl | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const villageUrls = extractPublicVillageUrls(trimmed);
  const urls = villageUrls.length === 1 ? villageUrls : extractHttpUrls(trimmed);
  if (urls.length !== 1) return null;

  const url = urls[0]!;
  if (trimmed === url) {
    return { caption: "", url };
  }

  const caption = trimmed
    .split(url)
    .join(" ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { caption, url };
}

export type BlooioSendWithLinkPreviewInput = {
  fromPhoneE164: string;
  toPhoneE164: string;
  caption: string;
  url: string;
  /**
   * Base Idempotency-Key. The caption and URL bubbles get their own keys
   * derived from it, so a retried send replays both instead of re-texting.
   */
  idempotencyKey?: string;
};

const derivedKey = (base: string | undefined, part: string) =>
  base ? { idempotencyKey: `${base}:${part}` } : {};

async function sendOne(input: {
  fromPhoneE164: string;
  toPhoneE164: string;
  body: string | string[];
  idempotencyKey?: string;
}): Promise<BlooioSendMessageResult> {
  return blooioAdapter.send(input);
}

/**
 * Send caption (if non-empty), then a URL-only message so iOS can OG-unfurl.
 * Combined status is "sent" only if every attempted send succeeded.
 * messageSid is from the URL message when sent, else the caption message.
 */
export async function blooioSendWithLinkPreview(
  input: BlooioSendWithLinkPreviewInput,
): Promise<BlooioSendMessageResult> {
  const caption = input.caption.trim();
  const url = input.url.trim();
  if (!url) {
    return { messageSid: "", status: "failed", error: "missing_url" };
  }

  let captionResult: BlooioSendMessageResult | null = null;
  if (caption) {
    captionResult = await sendOne({
      fromPhoneE164: input.fromPhoneE164,
      toPhoneE164: input.toPhoneE164,
      body: caption,
      ...derivedKey(input.idempotencyKey, "caption"),
    });
    if (captionResult.status !== "accepted") {
      return captionResult;
    }
  }

  const urlResult = await sendOne({
    fromPhoneE164: input.fromPhoneE164,
    toPhoneE164: input.toPhoneE164,
    body: url,
    ...derivedKey(input.idempotencyKey, "url"),
  });

  if (urlResult.status !== "accepted") {
    return urlResult;
  }

  return {
    messageSid: urlResult.messageSid || captionResult?.messageSid || "",
    status: "accepted",
  };
}

/**
 * Send a freeform SMS body. When it contains exactly one Village public URL,
 * split into caption + URL-only follow-up for OG previews.
 */
export async function blooioSendSmsPreferLinkPreview(input: {
  fromPhoneE164: string;
  toPhoneE164: string;
  body: string | string[];
  idempotencyKey?: string;
  /** Send as one message even with a URL (draft preview + send question). */
  keepLinkInline?: boolean;
}): Promise<BlooioSendMessageResult> {
  if (Array.isArray(input.body) || input.keepLinkInline) {
    return sendOne({
      fromPhoneE164: input.fromPhoneE164,
      toPhoneE164: input.toPhoneE164,
      body: input.body,
      idempotencyKey: input.idempotencyKey,
    });
  }
  const split = splitCaptionAndUrl(input.body);
  if (!split) {
    return sendOne({
      fromPhoneE164: input.fromPhoneE164,
      toPhoneE164: input.toPhoneE164,
      body: input.body,
      idempotencyKey: input.idempotencyKey,
    });
  }
  if (!split.caption) {
    return sendOne({
      fromPhoneE164: input.fromPhoneE164,
      toPhoneE164: input.toPhoneE164,
      body: split.url,
      idempotencyKey: input.idempotencyKey,
    });
  }
  return blooioSendWithLinkPreview({
    fromPhoneE164: input.fromPhoneE164,
    toPhoneE164: input.toPhoneE164,
    caption: split.caption,
    url: split.url,
    idempotencyKey: input.idempotencyKey,
  });
}

const DRAFT_TOOL_NAMES = new Set([
  "draft_quote",
  "draft_invoice",
  "create_quote",
  "create_invoice",
]);

const resultText = (result: unknown): string =>
  typeof result === "string" ? result : String(result ?? "");

/** Document numbers a draft result says it voided ("This replaces draft INV-0024 ..."). */
function replacedDocumentNumbers(result: string): string[] {
  const list = /^This replaces drafts? (.+?), which (?:is|are) now voided\./m.exec(result)?.[1];
  if (!list) return [];
  return list
    .split(/[\s,]+/)
    .filter((token) => token && token.toLowerCase() !== "and");
}

/**
 * Quote/invoice Links from draft_* results this turn whose provider preview
 * rides on the agent reply (see PROVIDER_PREVIEW_ATTACHED_MARKER). A draft a
 * later draft in the same turn replaced (and voided) is left out.
 */
export function deferredDocumentPreviewUrls(
  toolCalls: ReadonlyArray<{ name: string; result?: unknown }>,
): string[] {
  const drafts = toolCalls
    .filter((tc) => DRAFT_TOOL_NAMES.has(tc.name))
    .map((tc) => resultText(tc.result));
  const replaced = new Set(drafts.flatMap(replacedDocumentNumbers));

  const urls: string[] = [];
  for (const result of drafts) {
    if (!result.includes(PROVIDER_PREVIEW_ATTACHED_MARKER)) continue;
    const number = /^(?:Invoice|Receipt|Quote):\s*(\S+)\s*$/m.exec(result)?.[1];
    if (number && replaced.has(number)) continue;
    const link = /^Link:\s*(\S+)/m.exec(result)?.[1];
    if (link && !urls.includes(link)) urls.push(link);
  }
  return urls;
}

function stripDocumentUrls(text: string): string {
  const urls = extractPublicVillageUrls(text).filter((url) => {
    try {
      const path = new URL(url).pathname.toLowerCase();
      return path.startsWith("/quotes/") || path.startsWith("/invoices/");
    } catch {
      return false;
    }
  });
  let cleaned = text;
  for (const url of urls) {
    cleaned = cleaned.split(url).join(" ");
  }
  return cleaned
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * English "send it?" question. Callers that know the provider's language pass
 * `documentPreviewQuestion()` (src/lib/delivery/document-preview-question.ts).
 */
export const DOCUMENT_PREVIEW_FALLBACK_QUESTION = localizeProviderCopy(
  "document_preview_send_question",
  "en",
);

/**
 * Put every not-yet-attached draft Link at the end of the agent's SMS (one per
 * line) so the provider gets the documents and the "send it?" question in ONE
 * message. Two sends (question, then a URL-only bubble) race: the unfurl is
 * slow and the question lands first, so providers confirm before seeing the
 * document. A turn that drafted two invoices (two customers) attaches both
 * here rather than leaving one for a stray follow-up bubble.
 * Storefront (/s/) links are left alone.
 *
 * `url` is the last Link attached (null when none); `urls` lists all of them.
 */
export function attachDeferredDocumentPreview(
  body: string,
  toolCalls: ReadonlyArray<{ name: string; result?: unknown }>,
  alreadyAttached: ReadonlySet<string> = new Set(),
  fallbackQuestion: string = DOCUMENT_PREVIEW_FALLBACK_QUESTION,
): { body: string; url: string | null; urls: string[] } {
  const pending = deferredDocumentPreviewUrls(toolCalls).filter(
    (url) => !alreadyAttached.has(url),
  );
  const url = pending[pending.length - 1] ?? null;
  if (!url) return { body, url: null, urls: [] };
  const text = stripDocumentUrls(body) || fallbackQuestion;
  return { body: `${text}\n${pending.join("\n")}`, url, urls: pending };
}

export { SEND_QUEUED_MARKER };

/** A draft this turn was already sent: don't ask "should I send it?" after it. */
export function draftSendQueued(toolCalls: ReadonlyArray<{ name: string; result?: unknown }>): boolean {
  return toolCalls.some(
    (tc) => DRAFT_TOOL_NAMES.has(tc.name) && resultText(tc.result).includes(SEND_QUEUED_MARKER),
  );
}
