import type { Prisma } from "@/records/db/client";

type NotificationReadData = Record<string, unknown>;

function stringValue(data: NotificationReadData, key: string): string | null {
  const value = data[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function calendarDate(value: string | Date | null | undefined): string | null {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (!value) return null;
  const match = /^\d{4}-\d{2}-\d{2}/.exec(value);
  return match?.[0] ?? null;
}

/** Builds the canonical provider calendar destination for a booking alert. */
export function bookingNotificationHref(params: {
  bookingId: string;
  scheduledAt?: string | Date | null;
}): string {
  const query = new URLSearchParams({ view: "day", job: params.bookingId });
  const date = calendarDate(params.scheduledAt);
  if (date) query.set("date", date);
  return `/dashboard/calendar?${query.toString()}`;
}

export function bookingNotificationData(
  bookingId: string,
  scheduledAt: string | Date,
  data: Prisma.InputJsonObject = {},
): Prisma.InputJsonObject {
  const scheduledAtValue = scheduledAt instanceof Date ? scheduledAt.toISOString() : scheduledAt;
  return {
    ...data,
    booking_id: bookingId,
    scheduled_at: scheduledAtValue,
    deepLink: bookingNotificationHref({ bookingId, scheduledAt }),
  };
}

/**
 * Resolves current payloads and older rows that only stored entity IDs.
 * Explicit internal links win so inbox, quote, and invoice alerts stay intact.
 */
export function notificationHref(data: NotificationReadData | null | undefined): string | null {
  if (!data) return null;
  const explicit = stringValue(data, "deepLink");
  if (explicit?.startsWith("/")) return explicit;

  const conversationId = stringValue(data, "conversation_id");
  if (conversationId) return `/inbox?thread=${encodeURIComponent(conversationId)}`;

  const bookingId = stringValue(data, "booking_id");
  if (bookingId) {
    return bookingNotificationHref({
      bookingId,
      scheduledAt: stringValue(data, "scheduled_at"),
    });
  }

  const invoiceId = stringValue(data, "invoice_id");
  if (invoiceId) return `/invoices/${encodeURIComponent(invoiceId)}`;

  const quoteId = stringValue(data, "quote_id");
  if (quoteId) return `/quotes/${encodeURIComponent(quoteId)}`;

  return null;
}
