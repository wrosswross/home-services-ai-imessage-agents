// Match how a provider says a customer ("the Hendersons", "Dana") to the
// customers they already sent us ("Henderson Family", "Dana Brooks").

const NAME_NOISE = new Set(["the", "family", "house", "home", "mr", "mrs", "ms", "dr", "and"]);

/** "the Hendersons" and "Henderson Family" both become {"henderson"}. */
export function nameTokens(value: string): Set<string> {
  return new Set(
    value
      .toLowerCase()
      .replace(/[^a-z\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 1 && !NAME_NOISE.has(t))
      .map((t) => (t.length > 3 && t.endsWith("s") ? t.slice(0, -1) : t)),
  );
}

/** One customer, "ambiguous" when several fit, or null when none do. */
export function matchCustomerByLabel<T extends { name: string }>(
  label: string,
  customers: T[],
): T | "ambiguous" | null {
  const want = nameTokens(label);
  if (want.size === 0) return null;
  const exact = customers.filter((c) => c.name.toLowerCase() === label.trim().toLowerCase());
  if (exact.length === 1) return exact[0]!;
  const hits = customers.filter((c) => [...nameTokens(c.name)].some((t) => want.has(t)));
  if (hits.length === 1) return hits[0]!;
  return hits.length > 1 ? "ambiguous" : null;
}
