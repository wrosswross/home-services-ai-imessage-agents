import { createHash } from "node:crypto";

import { sanitizeQboName, type VillageCustomer, type VillageItem } from "@/records/lib/quickbooks/match";

/**
 * What Village sends for a customer or an item, plus the hashes that decide
 * whether a record changed since it was last sent, and the `requestid` that
 * makes a retried create safe.
 */

/**
 * The one item for invoice lines with no item of their own (custom lines).
 * Named "Other services" and stored in quickbooks_connections.other_services_item_id.
 */
export const OTHER_SERVICES_ITEM_NAME = "Other services";

const sha = (value: string): string => createHash("sha256").update(value).digest("hex");

const clip = (value: string | null, max: number): string | null => {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, max) : null;
};

/**
 * 64 characters: 48 for the contact fields, 16 for the name. Kept apart so an
 * email edit never renames a customer the owner already had in QuickBooks.
 */
export function customerHash(customer: VillageCustomer): string {
  const fields = JSON.stringify([
    clip(customer.email, 100)?.toLowerCase() ?? null,
    clip(customer.phone, 30),
    clip(customer.addressLine1, 500),
    clip(customer.city, 255),
    clip(customer.state, 255),
    clip(customer.zip, 30),
  ]);
  return `${sha(fields).slice(0, 48)}${nameHash(customer.name)}`;
}

export function nameHash(name: string): string {
  return sha(sanitizeQboName(name).toLowerCase()).slice(0, 16);
}

export const hashNamePart = (hash: string | null): string | null =>
  hash && hash.length === 64 ? hash.slice(48) : null;
export const hashFieldsPart = (hash: string | null): string | null =>
  hash && hash.length === 64 ? hash.slice(0, 48) : null;

/** Deterministic, under Intuit's 50 characters: the same attempt always reuses its id. */
export function qboRequestId(parts: readonly string[]): string {
  return sha(parts.join("|")).slice(0, 40);
}

type Body = Record<string, unknown>;

/** Contact fields Village has. Empty ones are left out, so nothing in QuickBooks is blanked. */
function contactFields(customer: VillageCustomer): Body {
  const body: Body = {};
  const email = clip(customer.email, 100);
  if (email && email.includes("@")) body.PrimaryEmailAddr = { Address: email };
  const phone = clip(customer.phone, 30);
  if (phone) body.PrimaryPhone = { FreeFormNumber: phone };
  const address: Body = {};
  const line1 = clip(customer.addressLine1, 500);
  const city = clip(customer.city, 255);
  const state = clip(customer.state, 255);
  const zip = clip(customer.zip, 30);
  if (line1) address.Line1 = line1;
  if (city) address.City = city;
  if (state) address.CountrySubDivisionCode = state;
  if (zip) address.PostalCode = zip;
  if (Object.keys(address).length > 0) body.BillAddr = address;
  return body;
}

export function customerCreateBody(customer: VillageCustomer, displayName: string): Body {
  return { DisplayName: displayName, ...contactFields(customer) };
}

/** A sparse update. DisplayName goes only when the Village name itself changed. */
export function customerUpdateBody(
  customer: VillageCustomer,
  link: { qboId: string; syncToken: string },
  displayName: string | null,
): Body {
  return {
    Id: link.qboId,
    SyncToken: link.syncToken,
    sparse: true,
    ...(displayName ? { DisplayName: displayName } : {}),
    ...contactFields(customer),
  };
}

const dollars = (cents: number | null): number | undefined =>
  cents != null && Number.isFinite(cents) && cents >= 0 ? cents / 100 : undefined;

/** A Service item to the income account picked at connect. */
export function itemCreateBody(
  name: string,
  incomeAccountId: string,
  item?: Pick<VillageItem, "description" | "priceCents">,
): Body {
  const body: Body = { Name: name, Type: "Service", IncomeAccountRef: { value: incomeAccountId } };
  const description = clip(item?.description ?? null, 4000);
  if (description) body.Description = description;
  const price = dollars(item?.priceCents ?? null);
  if (price !== undefined) body.UnitPrice = price;
  return body;
}

export function itemRenameBody(link: { qboId: string; syncToken: string }, name: string): Body {
  return { Id: link.qboId, SyncToken: link.syncToken, sparse: true, Name: name };
}
