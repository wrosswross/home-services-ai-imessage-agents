/** True when the customer named a day and/or clock time, not a vague "when free?" */

const CLOCK =
  /\b([01]?\d|2[0-3])(:[0-5]\d)?\s*(a\.?m\.?|p\.?m\.?)\b|\b([01]?\d|2[0-3]):[0-5]\d\b/i;
const DAY_WORD =
  /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|today)\b/i;
const RELATIVE_DAY = /\bnext\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const BOOK_PHRASE = /\b(book|reschedule|plan for|hold|lock in|schedule)\b/i;

export function isConcreteSchedulingAsk(text: string | null | undefined): boolean {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return false;
  if (ISO_DAY.test(trimmed)) return true;
  if (CLOCK.test(trimmed)) return true;
  if (DAY_WORD.test(trimmed) || RELATIVE_DAY.test(trimmed)) return true;
  return BOOK_PHRASE.test(trimmed);
}

/** Group availability: notify Inbox on a dated/timed ask; stay quiet on "what days work?" */
export function shouldNotifyGroupAvailability(input: {
  targetDate: string;
  inquiryNote?: string | null;
}): boolean {
  return isConcreteSchedulingAsk(input.targetDate) || isConcreteSchedulingAsk(input.inquiryNote);
}

function historyText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (typeof block === "string") return block;
      if (block && typeof block === "object" && "text" in block) {
        return typeof (block as { text: unknown }).text === "string"
          ? (block as { text: string }).text
          : "";
      }
      return "";
    })
    .join(" ");
}

export function lastAssistantAskedQuestion(
  history: ReadonlyArray<{ role: string; content: unknown }>,
): boolean {
  const last = [...history].reverse().find((m) => m.role === "assistant");
  if (!last) return false;
  return historyText(last.content).includes("?");
}
