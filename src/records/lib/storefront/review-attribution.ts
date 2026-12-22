export function formatReviewAttribution(rawAuthor: string): string {
  const cleaned = rawAuthor.trim().replace(/\s+/g, " ");
  if (cleaned.length === 0) return "Anonymous";

  const parts = cleaned.split(" ");
  const first = parts[0] ?? "";

  if (parts.length === 1) {
    return first;
  }

  const last = parts[parts.length - 1] ?? "";
  const lastInitialRaw = last.charAt(0);
  if (lastInitialRaw.length === 0) return first;

  const lastInitial = `${lastInitialRaw.toUpperCase()}.`;

  if (last === lastInitial) return `${first} ${last}`;

  return `${first} ${lastInitial}`;
}
