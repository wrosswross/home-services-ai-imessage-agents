// Customer matching for Vinny: one match, up to three
// candidates to ask about, or none. Village owns the CRM rows, so the match
// and any create happen here, never in the messaging side.
import { findCrmByContact } from "@/records/lib/customers/dossier";
import { resolveOrCreateCustomer } from "@/records/lib/customers/resolve-or-create";
import { prisma } from "@/records/lib/prisma";
import { DRAFTED_VIA_VINNY } from "@/records/lib/internal-comms/route";

export const MAX_CUSTOMER_CANDIDATES = 3;
/** Enough for any one owner's CRM; matching is in memory after this read. */
const NAME_SCAN_LIMIT = 5000;

const HONORIFICS = new Set(["mr", "mrs", "ms", "miss", "mx", "dr", "sir", "madam"]);

export type CustomerSummary = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  addressLine1: string | null;
};

export type CustomerResolution =
  | {
      result: "match";
      matchedOn: "phone" | "email" | "name";
      confidence: "exact" | "close";
      customer: CustomerSummary;
    }
  | { result: "candidates"; candidates: CustomerSummary[] }
  | { result: "none" };

/**
 * Booking titles from calendar invites leak into names as
 * "Dana Whitfield <> Haul Away Co and Moving". Keep the person's part.
 */
export function cleanCustomerName(raw: string): string {
  const beforeTitle = raw.split(/\s<>\s|<>/)[0] ?? raw;
  return beforeTitle.replace(/\s+/g, " ").trim();
}

/** "Ms.Georga  Whitfield" -> ["georga", "whitfield"]. */
export function nameTokens(raw: string): string[] {
  return cleanCustomerName(raw)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 0 && !HONORIFICS.has(token));
}

export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const curr = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    prev = curr;
  }
  return prev[b.length]!;
}

function tokenMatches(query: string, candidate: string): "exact" | "close" | null {
  if (query === candidate) return "exact";
  if (query.length >= 3 && candidate.startsWith(query)) return "close";
  const allowed = query.length >= 6 ? 2 : query.length >= 4 ? 1 : 0;
  return allowed > 0 && editDistance(query, candidate) <= allowed ? "close" : null;
}

/**
 * Score a saved name against what the owner typed. Every typed token has to
 * land on a different saved token ("Georga" -> "Georgia"); returns null when
 * one doesn't.
 */
export function scoreName(query: string[], candidate: string[]): "exact" | "close" | null {
  if (query.length === 0 || candidate.length === 0) return null;
  const used = new Set<number>();
  let allExact = query.length === candidate.length;
  for (const token of query) {
    let foundIndex = -1;
    let foundKind: "exact" | "close" | null = null;
    for (let index = 0; index < candidate.length; index += 1) {
      if (used.has(index)) continue;
      const kind = tokenMatches(token, candidate[index]!);
      if (!kind) continue;
      if (foundKind === null || kind === "exact") {
        foundIndex = index;
        foundKind = kind;
      }
      if (kind === "exact") break;
    }
    if (foundKind === null) return null;
    used.add(foundIndex);
    if (foundKind !== "exact") allExact = false;
  }
  return allExact ? "exact" : "close";
}

function summarize(row: {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  addressLine1: string | null;
}): CustomerSummary {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    addressLine1: row.addressLine1,
  };
}

const summarySelect = {
  id: true,
  name: true,
  phone: true,
  email: true,
  addressLine1: true,
  updatedAt: true,
} as const;

export async function resolveCustomerForTenant(input: {
  providerProfileId: string;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
}): Promise<CustomerResolution> {
  const phone = input.phone?.trim() || null;
  const email = input.email?.trim() || null;

  if (phone || email) {
    const byContact = await findCrmByContact(input.providerProfileId, {
      phone,
      email,
      name: input.name ?? null,
    });
    if (byContact) {
      const matchedOn =
        email && byContact.email?.toLowerCase() === email.toLowerCase() ? "email" : "phone";
      return { result: "match", matchedOn, confidence: "exact", customer: summarize(byContact) };
    }
  }

  const query = input.name ? nameTokens(input.name) : [];
  if (query.length === 0) return { result: "none" };

  const rows = await prisma.customer.findMany({
    where: { providerProfileId: input.providerProfileId },
    select: summarySelect,
    orderBy: { updatedAt: "desc" },
    take: NAME_SCAN_LIMIT,
  });

  const scored = rows
    .map((row) => ({ row, score: scoreName(query, nameTokens(row.name)) }))
    .filter((entry): entry is { row: (typeof rows)[number]; score: "exact" | "close" } =>
      Boolean(entry.score),
    );

  const exact = scored.filter((entry) => entry.score === "exact");
  // Two saved spellings of one person ("Georgia trujillo", "Dana Whitfield")
  // are a question for the owner, not a coin flip.
  if (exact.length === 1 && scored.length === 1) {
    return {
      result: "match",
      matchedOn: "name",
      confidence: "exact",
      customer: summarize(exact[0]!.row),
    };
  }
  if (exact.length === 0 && scored.length === 1) {
    return {
      result: "match",
      matchedOn: "name",
      confidence: "close",
      customer: summarize(scored[0]!.row),
    };
  }
  if (scored.length === 0) return { result: "none" };

  const ordered = [...exact, ...scored.filter((entry) => entry.score !== "exact")];
  return {
    result: "candidates",
    candidates: ordered.slice(0, MAX_CUSTOMER_CANDIDATES).map((entry) => summarize(entry.row)),
  };
}

/**
 * The CRM customer a Vinny write links to, with the name to put on the
 * record (the saved spelling, not "Ms.Georga"). A given id must belong to the
 * tenant. Without one, match by phone or email, else create the customer:
 * comms only gets here after customers/resolve said none, so a name-only
 * create is intended (Garcia's crew had no numbers yet).
 */
export async function ensureCustomerForTenant(input: {
  providerProfileId: string;
  customerId?: string | null;
  name: string;
  phone?: string | null;
  email?: string | null;
  addressLine1?: string | null;
  /** Which agent created the customer, if it does ("Vinny", "Claude"). */
  draftedVia?: string;
}): Promise<{ ok: true; customerId: string; name: string } | { ok: false }> {
  const typedName = cleanCustomerName(input.name) || "Customer";
  const lookup = async (id: string) =>
    prisma.customer.findFirst({
      where: { id, providerProfileId: input.providerProfileId },
      select: { id: true, name: true },
    });

  if (input.customerId) {
    const owned = await lookup(input.customerId);
    return owned
      ? { ok: true, customerId: owned.id, name: owned.name?.trim() || typedName }
      : { ok: false };
  }

  const viaContact = await resolveOrCreateCustomer({
    providerProfileId: input.providerProfileId,
    name: typedName,
    email: input.email ?? null,
    phone: input.phone ?? null,
    addressLine1: input.addressLine1 ?? null,
  });
  if (viaContact) {
    const row = await lookup(viaContact);
    return { ok: true, customerId: viaContact, name: row?.name?.trim() || typedName };
  }

  const created = await prisma.customer.create({
    data: {
      providerProfileId: input.providerProfileId,
      name: typedName,
      addressLine1: input.addressLine1?.trim() || null,
      draftedVia: input.draftedVia ?? DRAFTED_VIA_VINNY,
    },
    select: { id: true },
  });
  return { ok: true, customerId: created.id, name: typedName };
}
