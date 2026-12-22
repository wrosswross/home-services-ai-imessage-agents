import { createHash } from "node:crypto";

import type { InvoicePaymentMethod, LineItemType } from "@/records/db/client";

/**
 * What Village sends for an invoice and its payment. Pure: no I/O,
 * so the tests pin every shape Intuit gets.
 *
 * Invoice (Accounting API v3, minorversion 75): CustomerRef, TxnDate (the
 * day it was sent, in the business's zone), DueDate, DocNumber (Village's
 * number, at most 21 characters), PrivateNote (never shown to the customer),
 * and one SalesItemLine per Village line. Every line is non-taxable: sales
 * tax is not sent in version one. NON is a US tax code, so
 * only a US company's lines carry TaxCodeRef NON; other companies' lines go
 * without one (CompanyInfo.Country, read at connect).
 * Lines go to the service's mapped item, else the "Other services" item.
 * Credit lines go to the "Discounts" item as a negative line; a tip is a
 * "Tip" line.
 *
 * Payment: applied to the invoice through LinkedTxn, for the amount
 * collected (total plus tip). No DepositToAccountRef: Intuit puts a payment
 * with none in Undeposited Funds, which is where every payment lands until
 * the payout's deposit moves it. That also holds when the owner
 * renamed the account.
 */

export type InvoiceLine = {
  type: LineItemType;
  referenceId: string | null;
  name: string;
  description: string | null;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
};

export type InvoiceForSync = {
  id: string;
  invoiceNumber: string;
  status: string;
  customerId: string | null;
  customerName: string;
  customerEmail: string | null;
  totalCents: number;
  tipCents: number;
  serviceFeeCents: number;
  sentAt: Date | null;
  paidAt: Date | null;
  dueAt: Date | null;
  createdAt: Date;
  paymentSource: string;
  paymentMethod: InvoicePaymentMethod | null;
  notes: string | null;
  stripePaymentIntentId: string | null;
  lineItems: InvoiceLine[];
};

/** Item ids a line can point at. Null means "not made yet": the invoice waits. */
export type LineItemRefs = {
  /** The QuickBooks item linked to a Village service, package or add-on. */
  itemFor: (type: LineItemType, referenceId: string | null) => string | null;
  otherServicesItemId: string | null;
  tipItemId: string | null;
  discountItemId: string | null;
  /** False for a company outside the US: no TaxCodeRef (NON is US-only). Default true. */
  usCompany?: boolean;
};

type Body = Record<string, unknown>;

/** Intuit's DocNumber cap. */
export const DOC_NUMBER_MAX = 21;
/** Intuit's Duplicate Document Number error. */
export const DUPLICATE_DOC_NUMBER = "6140";

export const TIP_ITEM_NAME = "Tip";
export const TIPS_ACCOUNT_NAME = "Tips";
export const DISCOUNT_ITEM_NAME = "Discounts";
export const DISCOUNTS_ACCOUNT_NAME = "Discounts given";

/** US non-taxable tax code. */
const NON_TAXABLE = { value: "NON" } as const;

const US_COUNTRIES = new Set(["US", "USA", "UNITED STATES", "UNITED STATES OF AMERICA"]);

/**
 * Whether CompanyInfo.Country is the US. Unknown (null) counts as the US:
 * Village only connects US companies for now, so an unread country keeps
 * what every invoice already sent carries.
 */
export function isUsCompany(country: string | null): boolean {
  if (!country?.trim()) return true;
  return US_COUNTRIES.has(country.trim().toUpperCase());
}

const sha = (value: string): string => createHash("sha256").update(value).digest("hex");

const dollars = (cents: number): number => Math.round(cents) / 100;

/** "2026-11-23" for an instant in the business's zone. */
export function localDate(at: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(at);
  } catch {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(at);
  }
}

/** Village's number first, then a prefixed one if QuickBooks already has it. */
export function docNumberCandidates(invoiceNumber: string): string[] {
  const base = invoiceNumber.replace(/\s+/g, " ").trim().slice(0, DOC_NUMBER_MAX);
  if (!base) return [];
  const prefixed = (prefix: string) => `${prefix}${base}`.slice(0, DOC_NUMBER_MAX);
  return [...new Set([base, prefixed("V-"), prefixed("V2-"), prefixed("V3-")])];
}

/** What QuickBooks totals: every line plus the tip. Village's collected amount. */
export function collectedCents(invoice: Pick<InvoiceForSync, "totalCents" | "tipCents">): number {
  return invoice.totalCents + Math.max(0, invoice.tipCents);
}

const ITEM_LINE_TYPES: readonly LineItemType[] = ["service", "package", "addon"];

export type BuiltLines =
  | { ok: true; lines: Body[]; totalCents: number }
  | { ok: false; waitingFor: "other_services_item" | "tip_item" | "discount_item" };

function salesLine(
  itemId: string,
  amountCents: number,
  description: string | null,
  usCompany: boolean,
  qty?: { quantity: number; unitPriceCents: number },
): Body {
  const detail: Body = { ItemRef: { value: itemId } };
  if (usCompany) detail.TaxCodeRef = NON_TAXABLE;
  if (qty) {
    detail.Qty = qty.quantity;
    detail.UnitPrice = qty.unitPriceCents / 100;
  }
  return {
    DetailType: "SalesItemLineDetail",
    Amount: dollars(amountCents),
    ...(description ? { Description: description.slice(0, 4000) } : {}),
    SalesItemLineDetail: detail,
  };
}

const lineDescription = (line: InvoiceLine): string | null => {
  const name = line.name.trim();
  const extra = line.description?.trim();
  if (!name) return extra || null;
  return extra && extra !== name ? `${name}, ${extra}` : name;
};

/**
 * QuickBooks checks Amount against Qty times UnitPrice, so quantity and unit
 * price go only when they multiply to the line total exactly. Otherwise the
 * line carries its total alone.
 */
const quantityFor = (line: InvoiceLine) => {
  if (!(line.quantity > 0) || line.unitPriceCents < 0) return undefined;
  // Exact, not rounded: 1.333 x $33.33 is $44.43 in Village but not in QuickBooks.
  const product = line.unitPriceCents * line.quantity;
  if (Math.abs(product - line.lineTotalCents) > 1e-6) return undefined;
  return { quantity: line.quantity, unitPriceCents: line.unitPriceCents };
};

/** The invoice's lines for QuickBooks, or which special item it waits for. */
export function buildInvoiceLines(invoice: InvoiceForSync, refs: LineItemRefs): BuiltLines {
  const lines: Body[] = [];
  const us = refs.usCompany ?? true;
  let total = 0;
  for (const line of invoice.lineItems) {
    const amount = line.lineTotalCents;
    if (line.type === "credit" || amount < 0) {
      if (amount === 0) continue;
      if (!refs.discountItemId) return { ok: false, waitingFor: "discount_item" };
      lines.push(salesLine(refs.discountItemId, -Math.abs(amount), lineDescription(line), us));
      total -= Math.abs(amount);
      continue;
    }
    const mapped = ITEM_LINE_TYPES.includes(line.type)
      ? refs.itemFor(line.type, line.referenceId)
      : null;
    const itemId = mapped ?? refs.otherServicesItemId;
    if (!itemId) return { ok: false, waitingFor: "other_services_item" };
    lines.push(salesLine(itemId, amount, lineDescription(line), us, quantityFor(line)));
    total += amount;
  }
  if (invoice.serviceFeeCents > 0) {
    if (!refs.otherServicesItemId) return { ok: false, waitingFor: "other_services_item" };
    lines.push(salesLine(refs.otherServicesItemId, invoice.serviceFeeCents, "Service fee", us));
    total += invoice.serviceFeeCents;
  }
  if (invoice.tipCents > 0) {
    if (!refs.tipItemId) return { ok: false, waitingFor: "tip_item" };
    lines.push(salesLine(refs.tipItemId, invoice.tipCents, TIP_ITEM_NAME, us));
    total += invoice.tipCents;
  }
  return { ok: true, lines, totalCents: total };
}

/** Everything but Id, SyncToken and DocNumber; the same body creates and updates. */
export function invoiceFields(input: {
  invoice: InvoiceForSync;
  customerQboId: string;
  lines: Body[];
  timeZone: string;
}): Body {
  const { invoice } = input;
  const sentOn = invoice.sentAt ?? invoice.paidAt ?? invoice.createdAt;
  const body: Body = {
    CustomerRef: { value: input.customerQboId },
    TxnDate: localDate(sentOn, input.timeZone),
    Line: input.lines,
    PrivateNote: `Village invoice ${invoice.invoiceNumber}`.slice(0, 4000),
  };
  if (invoice.dueAt) body.DueDate = localDate(invoice.dueAt, input.timeZone);
  const email = invoice.customerEmail?.trim();
  if (email && email.includes("@") && email.length <= 100) body.BillEmail = { Address: email };
  return body;
}

/** Decides whether a pushed invoice changed in Village since it was sent. */
export function invoiceHash(fields: Body): string {
  return sha(JSON.stringify(fields)).slice(0, 64);
}

export const VOIDED_HASH = "voided";

export function invoiceCreateBody(fields: Body, docNumber: string): Body {
  return { ...fields, DocNumber: docNumber };
}

/** A sparse update: the Line array replaces every line on the QuickBooks invoice. */
export function invoiceUpdateBody(fields: Body, link: { qboId: string; syncToken: string }): Body {
  return { Id: link.qboId, SyncToken: link.syncToken, sparse: true, ...fields };
}

export function voidBody(link: { qboId: string; syncToken: string }): Body {
  return { Id: link.qboId, SyncToken: link.syncToken };
}

const NOTE_METHODS: [RegExp, InvoicePaymentMethod][] = [
  [/paid by cash\b/i, "cash"],
  [/paid by venmo\b/i, "venmo"],
  [/paid by zelle\b/i, "zelle"],
  [/paid by check\b/i, "check"],
  [/paid by card\b/i, "card"],
];

/**
 * How it was paid. A Stripe payment is a card. Otherwise the stored method,
 * else the "Paid by Venmo." line that markInvoicePaid wrote before the method was stored.
 * Null: Village doesn't know, and the payment goes without a method.
 */
export function paymentMethodOf(
  invoice: Pick<InvoiceForSync, "paymentSource" | "paymentMethod" | "notes">,
): InvoicePaymentMethod | null {
  if (invoice.paymentSource === "stripe") return "card";
  if (invoice.paymentMethod && invoice.paymentMethod !== "other") return invoice.paymentMethod;
  if (invoice.paymentMethod === "other") return null;
  for (const [pattern, method] of NOTE_METHODS) {
    if (pattern.test(invoice.notes ?? "")) return method;
  }
  return null;
}

/** QuickBooks names to look for, first one wins; the first is made when none exists. */
export const PAYMENT_METHOD_NAMES: Record<Exclude<InvoicePaymentMethod, "other">, string[]> = {
  card: ["Credit Card", "Card", "Credit card"],
  cash: ["Cash"],
  check: ["Check", "Cheque"],
  venmo: ["Venmo"],
  zelle: ["Zelle"],
};

export function paymentFields(input: {
  invoice: InvoiceForSync;
  customerQboId: string;
  invoiceQboId: string;
  amountCents: number;
  paymentMethodId: string | null;
  timeZone: string;
}): Body {
  const { invoice } = input;
  const paidOn = invoice.paidAt ?? invoice.sentAt ?? invoice.createdAt;
  const note =
    invoice.paymentSource === "stripe" && invoice.stripePaymentIntentId
      ? `Village invoice ${invoice.invoiceNumber}, card through Stripe (${invoice.stripePaymentIntentId})`
      : `Village invoice ${invoice.invoiceNumber}`;
  const body: Body = {
    CustomerRef: { value: input.customerQboId },
    TotalAmt: dollars(input.amountCents),
    TxnDate: localDate(paidOn, input.timeZone),
    PrivateNote: note.slice(0, 4000),
    Line: [
      {
        Amount: dollars(input.amountCents),
        LinkedTxn: [{ TxnId: input.invoiceQboId, TxnType: "Invoice" }],
      },
    ],
  };
  if (input.paymentMethodId) body.PaymentMethodRef = { value: input.paymentMethodId };
  return body;
}

export function paymentUpdateBody(fields: Body, link: { qboId: string; syncToken: string }): Body {
  return { Id: link.qboId, SyncToken: link.syncToken, sparse: true, ...fields };
}
