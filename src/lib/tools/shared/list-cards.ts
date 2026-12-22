// List chat cards for the recent invoices, recent quotes and upcoming jobs
// answers, in the owner's language. The app shows 5 rows, then "See all";
// each row opens its record. Status reads as colored text, never a pill.
// `totalCount` is every matching record, not the page the tool fetched.

import { invoiceRefundState } from "@/lib/provider/invoice-refund";
import type { BookingRow, InvoiceRow, QuoteRow } from "@/lib/provider/provider-data";
import { card } from "@/lib/tools/shared/card";
import { cardText, type CardCopyKey, type CardLanguage } from "@/lib/tools/shared/card-copy";
import { cardClock, cardDay } from "@/lib/tools/shared/card-format";
import type { CardTone, ListCard } from "@/lib/tools/shared/card-payload";

type StatusText = { key: CardCopyKey; tone: CardTone };

const STATUS: Record<string, StatusText> = {
  draft: { key: "statusDraft", tone: "neutral" },
  sent: { key: "statusSent", tone: "neutral" },
  viewed: { key: "statusViewed", tone: "neutral" },
  paid: { key: "statusPaid", tone: "positive" },
  overdue: { key: "statusOverdue", tone: "negative" },
  cancelled: { key: "statusCancelled", tone: "neutral" },
  accepted: { key: "statusAccepted", tone: "positive" },
  declined: { key: "statusDeclined", tone: "negative" },
  expired: { key: "statusExpired", tone: "neutral" },
  withdrawn: { key: "statusWithdrawn", tone: "neutral" },
  refunded: { key: "statusRefunded", tone: "neutral" },
  partly_refunded: { key: "statusPartlyRefunded", tone: "neutral" },
};

/** A refund wins over Paid: the invoice status stays "paid" after one. */
function invoiceCardStatus(inv: InvoiceRow): string {
  const refund = invoiceRefundState(inv);
  if (refund === "full") return "refunded";
  if (refund === "partial") return "partly_refunded";
  return inv.status;
}

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function statusText(status: string, language: CardLanguage): { status: string; statusTone: CardTone } {
  const known = STATUS[status];
  return known
    ? { status: cardText(language, known.key), statusTone: known.tone }
    : { status: capitalize(status.replace(/_/g, " ")), statusTone: "neutral" };
}

const filteredTitle = (
  language: CardLanguage,
  key: "filteredInvoices" | "filteredQuotes",
  statusFilter: string,
): string => {
  const label = statusText(statusFilter, language).status;
  return capitalize(cardText(language, key, { status: language === "en" ? label : label.toLowerCase() }));
};

/** Recent invoices, newest first. */
export function buildInvoiceListCard(
  invoices: InvoiceRow[],
  opts: { totalCount: number; statusFilter?: string; language?: CardLanguage },
): ListCard | null {
  const language = opts.language ?? "en";
  const owing = invoices.some((i) => ["sent", "viewed", "overdue"].includes(i.status));
  return card("list", {
    entity: "invoice",
    title: opts.statusFilter
      ? filteredTitle(language, "filteredInvoices", opts.statusFilter)
      : cardText(language, "recentInvoices"),
    rows: invoices.map((inv) => ({
      ref: { entity: "invoice" as const, id: inv.id },
      title: inv.customerName.trim() || inv.invoiceNumber,
      subtitle: inv.invoiceNumber,
      amountCents: inv.totalCents,
      ...statusText(invoiceCardStatus(inv), language),
    })),
    totalCount: Math.max(opts.totalCount, invoices.length),
    seeAll: { screen: "invoices" },
    open: { screen: "invoices" },
    quickReply: owing
      ? {
          label: cardText(language, "whoOwesLabel").slice(0, 40),
          prompt: cardText(language, "whoOwesPrompt"),
        }
      : undefined,
  });
}

/** Recent quotes, newest first. */
export function buildQuoteListCard(
  quotes: QuoteRow[],
  opts: { totalCount: number; statusFilter?: string; language?: CardLanguage },
): ListCard | null {
  const language = opts.language ?? "en";
  const open = quotes.some((q) => q.status === "sent" || q.status === "viewed");
  return card("list", {
    entity: "quote",
    title: opts.statusFilter
      ? filteredTitle(language, "filteredQuotes", opts.statusFilter)
      : cardText(language, "recentQuotes"),
    rows: quotes.map((q) => ({
      ref: { entity: "quote" as const, id: q.id },
      title: q.customerName.trim() || cardText(language, "quote"),
      amountCents: q.totalCents,
      ...statusText(q.status, language),
    })),
    totalCount: Math.max(opts.totalCount, quotes.length),
    seeAll: { screen: "quotes" },
    open: { screen: "quotes" },
    quickReply: open
      ? {
          label: cardText(language, "followUpQuotesLabel").slice(0, 40),
          prompt: cardText(language, "followUpQuotesPrompt"),
        }
      : undefined,
  });
}

/** Upcoming jobs in order: "Fri, Nov 28, 9:00 AM, House wash". No money: crew-safe. */
export function buildUpcomingListCard(
  bookings: BookingRow[],
  days: number,
  wallNow: Date,
  language: CardLanguage = "en",
): ListCard | null {
  return card("list", {
    entity: "booking",
    title: cardText(language, "upcomingJobs", { n: days }),
    rows: bookings.map((b) => {
      const name = [b.customerFirstName, b.customerLastName].filter(Boolean).join(" ").trim();
      const when = `${cardDay(b.scheduledAt, wallNow, language)}, ${cardClock(b.scheduledAt, language)}`;
      return {
        ref: { entity: "booking" as const, id: b.id },
        title: name || b.serviceCategoryName?.trim() || cardText(language, "job"),
        subtitle: [when, b.serviceCategoryName?.trim()].filter(Boolean).join(", "),
      };
    }),
    totalCount: bookings.length,
    seeAll: { screen: "calendar" },
    open: { screen: "calendar" },
  });
}
