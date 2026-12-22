// A short closer ("Ok kool", "Awesome 😎", "thanks", a lone emoji) ends a
// beat of the conversation. The agent may rightly say nothing back. The
// onboarding fallback used to read that silence as a failure and answer
// "Sorry, I didn't quite catch that".

const CLOSERS = new Set([
  "ok",
  "okay",
  "k",
  "kk",
  "ok cool",
  "ok kool",
  "cool",
  "kool",
  "awesome",
  "great",
  "nice",
  "perfect",
  "sweet",
  "bet",
  "sounds good",
  "got it",
  "will do",
  "thanks",
  "thank you",
  "thx",
  "ty",
  "lol",
  "haha",
  "yep",
  "yup",
]);

// Emoji, other pictographs, and the joiners that build them.
const EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}‍️]/gu;

/** True for a text that only acknowledges, with nothing to answer. */
export function isAcknowledgmentOnly(body: string): boolean {
  const withoutEmoji = body.replace(EMOJI, " ");
  const hadEmoji = withoutEmoji !== body;
  const words = withoutEmoji
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!words) return hadEmoji;
  return CLOSERS.has(words);
}
