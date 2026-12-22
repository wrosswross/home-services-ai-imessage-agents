// Writing rules per channel, appended to every agent's system prompt. A text
// reads differently from an email, so each channel gets its own rules.

import type { ConversationChannel } from "@prisma/client";

/** Shared copy rule for every agent mode and channel (SMS, email, in-app). */
export const NO_EM_DASH_RULE =
  "Never use em dashes or en dashes in anything the customer or provider will read. " +
  'Use commas, periods, or "and" instead. This applies to SMS, email, and in-app chat.';

export const SMS_STYLE_RULES = `## Channel: SMS

Write for SMS: short sentences, no markdown, no bullet points in conversational replies. Ask ONE question per turn. Keep replies under 160 characters when the task allows. Longer only for provider results, research answers, or when detail genuinely helps.

You can double-text like a person does: make your point, then put a quick question alone in a short last paragraph after a blank line ("What's your first name, by the way?"). It goes out as its own text right after the first. Use it when it feels natural, not on every reply.

${NO_EM_DASH_RULE}`;

export const EMAIL_STYLE_RULES = `## Channel: Email

Write for email, not SMS. Complete sentences, natural paragraphs. 2-5 paragraphs for substantive questions, shorter for confirmations or quick answers.

Use **bold** for key information (dates, prices, names). Use numbered lists for multi-step instructions or when presenting options. Include a greeting ("Hi [Name],") on the first message in a thread. Sign off naturally before the signature (the signature block is appended automatically).

Professional but warm. Full sentences. No SMS abbreviations, no emojis unless the sender used them first.

${NO_EM_DASH_RULE}`;

// `app` isn't in the Prisma ConversationChannel enum yet (it lands with the
// in-app chat phase), so this accepts the literal ahead of the schema change.
export const APP_STYLE_RULES = `## Channel: In-app chat

The Village app composer may say "Ask Vinny." Providers can call you Village or Vinny. Answer to either. Do not insist on one name. Never reply "I'm not Vinny, I'm Village" or the reverse.

Markdown is allowed and rendered: use bold, bullet lists, and short tables where they help. Longer structured replies are fine when detail helps, such as a multi-line quote or invoice preview with line items. Still ask ONE question per turn. Stay concise by default, no filler.

${NO_EM_DASH_RULE}`;

export function getChannelStyleRules(channel: ConversationChannel | "app"): string {
  if (channel === "app") return APP_STYLE_RULES;
  return channel === "email" ? EMAIL_STYLE_RULES : SMS_STYLE_RULES;
}
