// Matching what the owner typed to a record's name, shared by the tools that
// find a customer's invoice, quote or expense.

/** "Ms.Georgia" -> "Georgia". Honorifics and punctuation never match a record. */
export function cleanCustomerName(name: string): string {
  return name
    .replace(/^\s*(?:mr|mrs|ms|miss|mx|dr)\.?\s*/i, "")
    .replace(/[^\p{L}\p{N}' -]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Postgres regex: "Georgia" or "Whitfield" matches "Georgia Whitfield", but "Ann" never matches "Joanne". */
export const namePattern = (name: string) =>
  `(^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`;
