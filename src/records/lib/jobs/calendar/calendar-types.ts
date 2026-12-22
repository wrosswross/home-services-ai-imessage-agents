import type { JobItem } from "@/records/lib/jobs/job-item";

export type CalendarStatus =
  | "scheduled"
  | "on_the_way"
  | "working"
  | "done"
  | "quote"
  | "requested";

export interface CalendarItem {
  id: string;
  /**
   * Parent Booking id when `source === "booking"`. Calendar `id` is the
   * JobDay id so drag-reschedule can target a single day; edit/hydrate/
   * crew APIs still need the booking id.
   */
  bookingId?: string;
  source: "booking" | "crew_dispatch";
  date: string; // 'YYYY-MM-DD' UTC bucket
  start: string; // ISO datetime
  end: string | null;
  timeLabel: string; // '8:30'
  ampm: "AM" | "PM";
  service: string;
  customerName: string;
  /** Optional CRM / profile phone for the detail rail. */
  customerPhone?: string | null;
  /** CustomerProfile id when the jobs feed included it (dossier deep-link). */
  customerProfileId?: string | null;
  area: string; // city
  address: string;
  priceLabel: string; // formatCents result or 'Est. $200+'
  priceCents: number | null;
  status: CalendarStatus;
  note: string | null;
  conversationId: string | null;
  // Job-site coordinates for the "Route on Google Maps" feature. Bookings
  // always have real (non-null) coordinates in the DB, but some creation
  // paths persist an unresolved (0, 0) placeholder; mapsRouteHref treats
  // that as "no coordinates" and falls back to `address`/`area`.
  // CrewDispatch has no stored coordinates at all, so this is always null
  // there. Optional so existing lean test fixtures don't need updating.
  latitude?: number | null;
  longitude?: number | null;
  /** 0-based index of this day within the parent booking's JobDay list. */
  dayIndex?: number;
  /** Total JobDay count for the parent booking (1 for single-day jobs). */
  dayCount?: number;
  /**
   * Job repeats: it came from a RecurrenceRule or a ServiceAgreement. Drives the
   * ⇄ glyph the Day rail puts on recurring days. Optional so lean fixtures and
   * crew dispatches (never recurring) don't need updating.
   */
  recurring?: boolean;
  /** Provider-only: the AI connector that created this job (e.g. "Claude"), if any. */
  draftedVia?: string | null;
  /** Day-queue JobItem when the rail was opened from a live jobs feed row. */
  job?: JobItem;
}

export interface CalendarDayLoad {
  date: string; // 'YYYY-MM-DD'
  statuses: CalendarStatus[]; // ordered; first N shown as dots
  count: number;
  totalCents: number;
  /** True when any job that day repeats. Optional for older cached payloads. */
  recurring?: boolean;
}
