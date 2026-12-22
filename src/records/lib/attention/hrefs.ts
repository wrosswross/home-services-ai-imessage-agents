import { resolveCardDashboardHref } from "@/records/lib/inbox/card-dashboard-link";

export function attentionTaskHref(taskId: string): string {
  return `/inbox?task=${encodeURIComponent(taskId)}`;
}

export function attentionQuoteHref(quoteId: string): string {
  return resolveCardDashboardHref("quote", quoteId) ?? `/dashboard/quotes?id=${quoteId}`;
}

export function attentionInvoiceHref(invoiceId: string): string {
  return resolveCardDashboardHref("invoice", invoiceId) ?? `/dashboard/invoices?id=${invoiceId}`;
}

export function attentionBookingHref(bookingId: string): string {
  return resolveCardDashboardHref("booking", bookingId) ?? `/dashboard/calendar?id=${bookingId}`;
}
