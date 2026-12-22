// Work out who every row belongs to. Customers found across files merge by
// customer id, phone, email, then name plus street or ZIP. Work rows link to a
// customer through the plan's joins in order, then their own contact details;
// a work sheet with no customer list creates its customers. Against the
// provider's existing customers, a phone or email match merges (fill empty
// fields only, at commit); a name-only match is flagged, never merged.

import type { ImportPlan, JoinPlan } from "@/lib/import/plan-schema";
import { recordName, type RowRecord } from "@/lib/import/read-rows";
import type { AddressParts } from "@/lib/import/transforms/address";
import { nameTokens } from "@/lib/prospect/customer-match";

export type ExistingCustomer = { id: string; name: string; phone: string | null; email: string | null };

export type CustomerMatch =
  | { kind: "new" }
  | { kind: "merge"; existingId: string; by: "phone" | "email" }
  | { kind: "possible_duplicate"; existingIds: string[] };

export type ResolvedCustomer = {
  key: string;
  sources: RowRecord[];
  name: string | null;
  phone: string | null;
  otherPhones: string[];
  email: string | null;
  otherEmails: string[];
  address: AddressParts | null;
  otherAddresses: AddressParts[];
  notes: string[];
  secondPeople: string[];
  match: CustomerMatch;
};

export type RowLink = {
  record: RowRecord;
  customerKey: string | null;
  /** "ambiguous" when the row's name fits several customers and nothing else tells them apart. */
  via: "join" | "contact" | "name" | "created" | "ambiguous" | null;
};

export type Resolution = { customers: ResolvedCustomer[]; links: RowLink[] };

const CUSTOMER_ENTITIES = new Set(["customers", "properties"]);

const nameKey = (name: string | null): string | null => {
  if (!name) return null;
  const tokens = [...nameTokens(name)].sort();
  return tokens.length ? tokens.join(" ") : null;
};
const streetKey = (a: AddressParts | null): string | null =>
  a?.street ? a.street.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim() : null;

const sameAddress = (a: AddressParts, b: AddressParts): boolean => streetKey(a) === streetKey(b);

/** Index keys that identify the same customer within one run. */
const identityKeys = (rec: RowRecord): string[] => {
  const keys = [
    ...rec.primaryPhones.map((p) => `p:${p}`),
    ...rec.otherPhones.map((p) => `p:${p}`),
    ...rec.emails.map((e) => `e:${e}`),
  ];
  if (rec.customerRef) keys.push(`r:${rec.customerRef.toLowerCase()}`);
  const n = nameKey(recordName(rec));
  if (n) {
    const street = streetKey(rec.address);
    if (street) keys.push(`ns:${n}|${street}`);
    if (rec.address?.zip) keys.push(`nz:${n}|${rec.address.zip}`);
  }
  return keys;
};

type Cluster = { key: string; records: RowRecord[] };

const buildCustomer = (cluster: Cluster): ResolvedCustomer => {
  const recs = cluster.records;
  const phones = [...new Set(recs.flatMap((r) => [...r.primaryPhones, ...r.otherPhones]))];
  const primary = recs.flatMap((r) => r.primaryPhones)[0] ?? phones[0] ?? null;
  const emails = [...new Set(recs.flatMap((r) => r.emails))];
  const addresses: AddressParts[] = [];
  for (const a of recs.flatMap((r) => [r.address, ...r.otherAddresses])) {
    if (a?.street && !addresses.some((x) => sameAddress(x, a))) addresses.push(a);
  }
  return {
    key: cluster.key,
    sources: recs,
    name: recs.map(recordName).find(Boolean) ?? null,
    phone: primary,
    otherPhones: phones.filter((p) => p !== primary),
    email: emails[0] ?? null,
    otherEmails: emails.slice(1),
    address: addresses[0] ?? recs.find((r) => r.address)?.address ?? null,
    otherAddresses: addresses.slice(1),
    notes: [...new Set(recs.flatMap((r) => r.notes))],
    secondPeople: [...new Set(recs.map((r) => r.name?.secondPerson).filter((s): s is string => !!s))],
    match: { kind: "new" },
  };
};

const matchExisting = (c: ResolvedCustomer, existing: ExistingCustomer[]): CustomerMatch => {
  const phones = new Set([c.phone, ...c.otherPhones].filter(Boolean));
  const byPhone = existing.find((e) => e.phone && phones.has(e.phone));
  if (byPhone) return { kind: "merge", existingId: byPhone.id, by: "phone" };
  const emails = new Set([c.email, ...c.otherEmails].filter(Boolean).map((e) => e!.toLowerCase()));
  const byEmail = existing.find((e) => e.email && emails.has(e.email.toLowerCase()));
  if (byEmail) return { kind: "merge", existingId: byEmail.id, by: "email" };
  const n = nameKey(c.name);
  const byName = n ? existing.filter((e) => nameKey(e.name) === n) : [];
  return byName.length ? { kind: "possible_duplicate", existingIds: byName.map((e) => e.id) } : { kind: "new" };
};

/** Resolve customers and link every work row to one. */
export function resolveEntities(plan: ImportPlan, records: RowRecord[], existing: ExistingCustomer[]): Resolution {
  const clusters: Cluster[] = [];
  const index = new Map<string, Cluster>();
  const byName = new Map<string, Set<Cluster>>();

  const addToCluster = (rec: RowRecord, target: Cluster | null): Cluster => {
    let cluster = target;
    if (!cluster) {
      cluster = { key: `customer:${rec.file}#${rec.sheet}#${rec.sheetRow}`, records: [] };
      clusters.push(cluster);
    }
    cluster.records.push(rec);
    for (const k of identityKeys(rec)) if (!index.has(k)) index.set(k, cluster);
    const n = nameKey(recordName(rec));
    if (n) byName.set(n, (byName.get(n) ?? new Set()).add(cluster));
    return cluster;
  };
  const findByIdentity = (rec: RowRecord): Cluster | null => {
    for (const k of identityKeys(rec)) {
      const hit = index.get(k);
      if (hit) return hit;
    }
    return null;
  };

  for (const rec of records.filter((r) => CUSTOMER_ENTITIES.has(r.entity))) addToCluster(rec, findByIdentity(rec));

  const joinsFor = (rec: RowRecord): JoinPlan[] =>
    plan.joins.filter((j) => j.child.file === rec.file && j.child.sheet === rec.sheet && j.parentEntity === "customers");
  const viaJoin = (rec: RowRecord): Cluster | null => {
    for (const j of joinsFor(rec)) {
      const hit =
        j.by === "email" ? rec.emails.map((e) => index.get(`e:${e}`)).find(Boolean)
        : j.by === "phone" ? [...rec.primaryPhones, ...rec.otherPhones].map((p) => index.get(`p:${p}`)).find(Boolean)
        : j.by === "customer_ref" ? (rec.customerRef ? index.get(`r:${rec.customerRef.toLowerCase()}`) : undefined)
        : j.by === "name" ? uniqueByName(recordName(rec))
        : undefined;
      if (hit) return hit;
    }
    return null;
  };
  // A bare name links only when exactly one customer in the run has it.
  const uniqueByName = (name: string | null): Cluster | undefined => {
    const n = nameKey(name);
    const hits = n ? byName.get(n) : undefined;
    return hits && hits.size === 1 ? [...hits][0] : undefined;
  };

  const nameHits = (name: string | null): number => {
    const n = nameKey(name);
    return n ? (byName.get(n)?.size ?? 0) : 0;
  };

  const links: RowLink[] = [];
  const work = records.filter((r) => !CUSTOMER_ENTITIES.has(r.entity));
  for (const rec of work) {
    let cluster = viaJoin(rec);
    let via: RowLink["via"] = cluster ? "join" : null;
    if (!cluster) {
      cluster = findByIdentity(rec);
      if (cluster) via = "contact";
    }
    if (!cluster) {
      cluster = uniqueByName(recordName(rec)) ?? null;
      if (cluster) via = "name";
    }
    if (cluster) {
      // Work rows add what they know (a second phone, a gate code, another
      // property) to their customer.
      cluster.records.push(rec);
      for (const k of identityKeys(rec)) if (!index.has(k)) index.set(k, cluster);
    } else if (nameHits(recordName(rec)) > 1) {
      via = "ambiguous";
    } else if (recordName(rec) || rec.primaryPhones.length || rec.emails.length) {
      // Invoices that name their jobs get the customer from the job instead.
      if (rec.entity !== "invoices" || rec.jobRefs.length === 0) {
        cluster = addToCluster(rec, null);
        via = "created";
      }
    }
    links.push({ record: rec, customerKey: cluster?.key ?? null, via });
  }

  const customers = clusters.map(buildCustomer).map((c) => ({ ...c, match: matchExisting(c, existing) }));
  return { customers, links };
}
