// Double-texting: send a short trailing question as its own bubble.
//
// People text the point, then tack on a quick question a beat later ("Want me
// to set it up? It's free." then "What's your first name, by the way?"). One
// long bubble with both reads like a form. The agent signals it by putting the
// question alone in a short last paragraph; this splits only that exact shape
// so links, previews, and longer multi-paragraph replies are left alone.

const MAX_FOLLOW_UP_CHARS = 140;
const URL = /https?:\/\//i;

/** Two bubbles for "point\n\nshort question?", else null (send as one). */
export function splitDoubleText(body: string): [string, string] | null {
  if (URL.test(body)) return null;
  const parts = body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length !== 2) return null;
  const [first, second] = parts as [string, string];
  if (second.length > MAX_FOLLOW_UP_CHARS || !second.endsWith("?")) return null;
  if (second.includes("\n")) return null;
  return [first, second];
}
