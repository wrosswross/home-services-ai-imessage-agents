// Shared helpers for quote/invoice email subjects, attachment filenames,
// and customer-facing public URLs used by send/draft paths.

import { STOREFRONT_BASE_URL } from "@/lib/provider/storefront-url";
import { env } from "@/lib/env";

/** Format cents as money for email subjects: $50 or $50.50 (no trailing .00). */
export function formatDocumentMoney(cents: number): string {
  const dollars = cents / 100;
  if (Number.isInteger(dollars)) return `$${dollars}`;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(dollars);
}

const formatDocumentMoneyWithCents = (cents: number): string =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);

export function buildDocumentEmailSubject(opts: {
  kind: "quote" | "invoice";
  businessName: string;
  /** Unused in the subject (customer-facing copy names no customer). */
  customerName: string;
  totalCents: number;
  /** Invoice was collected in person, so the subject reads as a receipt. */
  isPaid?: boolean;
  /**
   * A receipt's subject is what the customer paid, tip included. An autopay
   * receipt passes the charged amount as totalCents and no tip.
   */
  tipCents?: number | null;
}): string {
  // Customer-facing, so no customer name. Cents always, to
  // match the "$170.00" in the email body and the text.
  const business = opts.businessName.trim();
  const from = !business || business === "Your provider" ? "your provider" : business;
  if (opts.kind === "invoice") {
    if (opts.isPaid) {
      const paid = opts.totalCents + Math.max(opts.tipCents ?? 0, 0);
      return `Receipt from ${from} for ${formatDocumentMoneyWithCents(paid)}`;
    }
    return `Invoice from ${from} for ${formatDocumentMoneyWithCents(opts.totalCents)}`;
  }
  return `Quote from ${from} for ${formatDocumentMoneyWithCents(opts.totalCents)}`;
}

/** Strip unsafe filesystem characters; prefer underscores over spaces. */
export function sanitizeFilenamePart(value: string): string {
  const cleaned = value
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^a-zA-Z0-9._-]/g, "")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned.slice(0, 80) || "Unknown";
}

/** `YYYY.MM.DD_BusinessName_CustomerName.pdf` (UTC date). */
export function buildDocumentPdfFilename(opts: {
  businessName: string;
  customerName: string;
  date?: Date;
}): string {
  const d = opts.date ?? new Date();
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const business = sanitizeFilenamePart(opts.businessName || "Provider");
  const customer = sanitizeFilenamePart(opts.customerName || "Customer");
  return `${yyyy}.${mm}.${dd}_${business}_${customer}.pdf`;
}

export function villageAppBase(): string {
  const fromEnv = env.VILLAGE_APP_URL?.trim() || STOREFRONT_BASE_URL;
  return fromEnv.replace(/\/+$/, "");
}

export function commsAppBase(): string {
  return (env.APP_URL ?? "http://localhost:3000").replace(/\/+$/, "");
}

/** Customer-facing Village page (HTML) for a quote or invoice token. */
export function buildDocumentPublicUrl(kind: "quote" | "invoice", token: string): string {
  const path = kind === "invoice" ? "invoices" : "quotes";
  return `${villageAppBase()}/${path}/${token}`;
}

/** Customer-facing Village review page for a request token. */
export function buildReviewPublicUrl(token: string): string {
  return `${villageAppBase()}/reviews/${token}`;
}

/** Comms PDF render URL for provider/customer review and attachments. */
export function buildDocumentPdfUrl(
  kind: "quote" | "invoice",
  token: string,
  filename?: string,
): string {
  const base = `${commsAppBase()}/api/documents/${kind}/${token}`;
  if (!filename) return base;
  return `${base}/${encodeURIComponent(filename)}`;
}

/** Payment page URL for invoice reminders (same as public invoice page). */
export function buildInvoicePaymentUrl(token: string): string {
  return buildDocumentPublicUrl("invoice", token);
}
