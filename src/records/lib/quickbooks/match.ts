import type { QboCustomer, QboItem } from "@/records/lib/quickbooks/entities";

/**
 * How a Village customer or service finds its QuickBooks record. Pure: no I/O,
 * so the preview and the push agree.
 *
 * Customers: same email (one match only), else same phone (digits only),
 * else the same name and only one customer has it. Two or more possible
 * matches at any step: the owner picks, once. No match: a new customer.
 * Services: one item per service, matched by name; the rest are made.
 */

export type VillageCustomer = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
};

export type CustomerMatch =
  | { kind: "matched"; method: "email" | "phone" | "name"; qbo: QboCustomer }
  | { kind: "new" }
  | { kind: "check"; candidates: QboCustomer[] };

export const normalizeEmail = (value: string | null | undefined): string | null => {
  const email = value?.trim().toLowerCase();
  return email && email.includes("@") ? email : null;
};

/** Every address in a QuickBooks email field (it may hold several, comma separated). */
export const emailsOf = (value: string | null): string[] =>
  (value ?? "")
    .split(/[,;\s]+/)
    .map((part) => normalizeEmail(part))
    .filter((email): email is string => Boolean(email));

/** Digits only; a US number's leading 1 dropped. Under 7 digits isn't a phone. */
export const normalizePhone = (value: string | null | undefined): string | null => {
  let digits = (value ?? "").replace(/\D+/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  return digits.length >= 7 ? digits : null;
};

/** Case and spacing ignored: QuickBooks treats "lisa park" and "Lisa Park" as one name. */
export const normalizeName = (value: string | null | undefined): string =>
  sanitizeQboName(value ?? "").toLowerCase();

/** QuickBooks names can't hold tabs, new lines or colons (colons mark sub-records). */
export function sanitizeQboName(value: string): string {
  return value
    .replace(/[:\t\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function pick(candidates: QboCustomer[], method: "email" | "phone" | "name"): CustomerMatch | null {
  if (candidates.length === 1) return { kind: "matched", method, qbo: candidates[0]! };
  if (candidates.length > 1) return { kind: "check", candidates };
  return null;
}

/** One Village customer against the company's customers. */
export function matchCustomer(
  customer: VillageCustomer,
  qbo: readonly QboCustomer[],
): CustomerMatch {
  const email = normalizeEmail(customer.email);
  if (email) {
    const found = pick(
      qbo.filter((row) => emailsOf(row.email).includes(email)),
      "email",
    );
    if (found) return found;
  }
  const phone = normalizePhone(customer.phone);
  if (phone) {
    const found = pick(
      qbo.filter((row) => row.phones.some((value) => normalizePhone(value) === phone)),
      "phone",
    );
    if (found) return found;
  }
  const name = normalizeName(customer.name);
  if (name) {
    const found = pick(
      qbo.filter((row) => normalizeName(row.displayName) === name),
      "name",
    );
    if (found) return found;
  }
  return { kind: "new" };
}

/**
 * Every customer at once. A match is only "the only one" when one Village
 * customer claims it too: two Village customers (Mike Chen twice, or two
 * records sharing an email or phone) matching one QuickBooks customer go to
 * the owner instead, and so does a QuickBooks customer already linked to
 * another Village customer (`linkedQboIds`). Village never ties two of its
 * customers to one QuickBooks customer unless the owner picked it.
 */
export function matchCustomers(
  customers: readonly VillageCustomer[],
  qbo: readonly QboCustomer[],
  linkedQboIds: ReadonlySet<string> = new Set(),
): Map<string, CustomerMatch> {
  const results = new Map<string, CustomerMatch>();
  const claims = new Map<string, number>();
  for (const customer of customers) {
    const match = matchCustomer(customer, qbo);
    results.set(customer.id, match);
    if (match.kind === "matched") {
      claims.set(match.qbo.id, (claims.get(match.qbo.id) ?? 0) + 1);
    }
  }
  for (const [id, match] of results) {
    if (
      match.kind === "matched" &&
      (claims.get(match.qbo.id)! > 1 || linkedQboIds.has(match.qbo.id))
    ) {
      results.set(id, { kind: "check", candidates: [match.qbo] });
    }
  }
  return results;
}

/** QuickBooks customer ids already linked to a Village customer in this company. */
export function linkedCustomerQboIds(
  links: Iterable<{ villageKind: string; qboId: string | null }>,
): Set<string> {
  const ids = new Set<string>();
  for (const link of links) {
    if (link.villageKind === "customer" && link.qboId) ids.add(link.qboId);
  }
  return ids;
}

/**
 * Names to try for a new customer, in order. DisplayName must be unique
 * across customers, vendors and employees (Intuit error 6240), so a clash
 * adds the city, then the street, then a number: "Lisa Park, Sandy Springs".
 */
export function customerNameCandidates(customer: VillageCustomer): string[] {
  const base = sanitizeQboName(customer.name).slice(0, 400) || "Customer";
  const names = [base];
  const city = customer.city ? sanitizeQboName(customer.city) : "";
  const street = customer.addressLine1 ? sanitizeQboName(customer.addressLine1) : "";
  if (city) names.push(`${base}, ${city}`);
  if (street) names.push(`${base}, ${street}`);
  names.push(`${base} (2)`, `${base} (3)`);
  return [...new Set(names.map((name) => name.slice(0, 500)))];
}

export type VillageItemKind = "provider_service" | "service_package" | "add_on";

export type VillageItem = {
  kind: VillageItemKind;
  id: string;
  name: string;
  description: string | null;
  priceCents: number | null;
};

/** The QuickBooks item with this name, if any (case and spacing ignored). */
export function matchItem(name: string, items: readonly QboItem[]): QboItem | null {
  const wanted = normalizeName(name);
  if (!wanted) return null;
  return items.find((item) => normalizeName(item.name) === wanted) ?? null;
}

/** Names to try for a new item: the service's own name, then a number on a clash. */
export function itemNameCandidates(name: string): string[] {
  const base = sanitizeQboName(name).slice(0, 95) || "Service";
  return [base, `${base} (2)`, `${base} (3)`];
}
