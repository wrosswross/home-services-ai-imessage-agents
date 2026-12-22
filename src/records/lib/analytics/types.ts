export type AnalyticsRange = "7d" | "30d" | "60d" | "90d" | "tm" | "lm" | "ytd" | "all";
/**
 * "leads" replaced "sources" in the tab row. "sources" stays
 * as the ad and link (UTM) detail, opened from a link on the Leads tab.
 */
export type AnalyticsTab = "overall" | "by-job" | "customers" | "leads" | "sources";

export const ANALYTICS_RANGES: AnalyticsRange[] = [
  "7d",
  "30d",
  "60d",
  "90d",
  "tm",
  "lm",
  "ytd",
  "all",
];

export interface SeriesPoint {
  date: string;
  value: number;
}

export type HeroKpiKind = "revenue" | "jobs" | "rating";

export interface HeroKpi {
  kind: HeroKpiKind;
  display: string;
  prefix?: "$";
  star?: boolean;
  deltaPct: number | null;
  series: SeriesPoint[];
  negative: boolean;
}

export interface UpcomingJob {
  id: string;
  title: string;
  scheduledAt: string;
  conversationId: string | null;
}

export interface OverviewModel {
  hero: HeroKpi[];
  upcomingTotalCents: number;
  activeJobs: number;
  upcomingJobs: UpcomingJob[];
  revenueDaily: SeriesPoint[];
  avgPerDayCents: number;
  recurringClients: {
    recurringCount: number;
    oneTimeCount: number;
    recurringPct: number;
  };
}

export interface JobCard {
  bookingId: string;
  title: string;
  tags: string[];
  customerName: string | null;
  addressLine1: string | null;
  totalCents: number;
  conversationId: string | null;
  scheduledDurationMin?: number | null;
  actualWallClockMin?: number | null;
  approvedLaborHours?: number | null;
  clockMode?: "on" | "off";
}

export interface JobTypeSeries {
  serviceId: string;
  serviceName: string;
  color: string | null;
  colorToken: string;
  totalCents: number;
  points: SeriesPoint[];
}

export interface ExpenseBucket {
  colorToken: string;
  label: string;
  amountCents: number;
}

export interface ServiceChip {
  serviceId: string;
  serviceName: string;
}

export interface ByJobModel {
  jobs: JobCard[];
  serviceChips: ServiceChip[];
  revenueByJobType: JobTypeSeries[];
  expenseBuckets: ExpenseBucket[];
  expenseTotalCents: number;
}

export type ClientStatus = "recurring" | "recommendation" | "overdue" | "one_time";

export interface ClientCard {
  customerProfileId: string;
  name: string;
  addressLine1: string | null;
  status: ClientStatus;
  incomeCents: number;
  jobsCount: number;
  unpaidInvoicesCount: number;
  conversationId: string | null;
}

export interface CustomerSource {
  totalCount: number;
  recurringCount: number;
  recommendationCount: number;
  otherCount: number;
}

export interface ByClientModel {
  clients: ClientCard[];
  customerSource: CustomerSource;
}

export interface JobDetail {
  bookingId: string;
  customerProfileId: string | null;
  title: string;
  tags: string[];
  customerName: string | null;
  addressLine1: string | null;
  startAt: string;
  endAt: string;
  revenueCents: number;
  profitCents: number;
  marginPct: number;
  revenueLines: { label: string; amountCents: number }[];
  expenseLines: { label: string; amountCents: number }[];
  durationLabel: string;
  scheduledDurationMin: number | null;
  actualWallClockMin: number | null;
  approvedLaborHours: number | null;
  clockMode: "on" | "off";
  crewLabor: Array<{
    crewMemberId: string;
    name: string;
    hours: number | null;
    payAmountCents: number;
    approvalStatus: string | null;
    payType: string;
  }>;
  crew: string | null;
  source: string;
  paymentStatus: "paid" | "unpaid" | "overdue";
  review: { quote: string; author: string; rating: number } | null;
}

export interface ClientActivityItem {
  id: string;
  kind: "invoice_sent" | "payment_received";
  label: string;
  at: string;
}

export interface ClientRecentJob {
  id: string;
  title: string;
  at: string;
  amountCents: number;
}

export interface ClientUnpaidInvoice {
  id: string;
  label: string;
  amountCents: number;
  dueAt: string;
  status: "overdue" | "sent";
  conversationId: string | null;
}

export interface ClientNoteItem {
  id: string;
  note: string;
  tags: string[];
  at: string;
}

export interface ClientDocumentItem {
  id: string;
  label: string;
  amountCents: number;
  status: string;
  at: string;
  token: string | null;
}

export interface ClientThreadMessage {
  id: string;
  direction: "inbound" | "outbound";
  channel: "sms" | "email";
  /** Body snippet, capped ~200 chars by comms. */
  snippet: string;
  createdAt: string;
  status: string;
}

export interface ClientThread {
  id: string;
  mode: string;
  lastMessageAt: string | null;
  messages: ClientThreadMessage[];
}

export interface ClientThreadsResponse {
  threads: ClientThread[];
}

export interface ClientDetail {
  customerProfileId: string;
  /** The client's User id; the key `/api/client-notes` upserts notes against. */
  customerUserId: string;
  conversationId: string | null;
  name: string;
  addressLine1: string | null;
  email: string | null;
  phone: string | null;
  status: ClientStatus;
  incomeCents: number;
  expensesCents: number;
  netCents: number;
  totalJobs: number;
  unpaidInvoicesCount: number;
  recentActivity: ClientActivityItem[];
  recentJobs: ClientRecentJob[];
  unpaidInvoices: ClientUnpaidInvoice[];
  notes: ClientNoteItem[];
  quotes: ClientDocumentItem[];
  invoices: ClientDocumentItem[];
}
