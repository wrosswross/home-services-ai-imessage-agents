import { tryNormalizePhoneStrict } from "@/records/lib/auth/phone";
import { invoiceCollectedCents } from "@/records/lib/invoices/tip";
import { isPrepaymentInvoice } from "@/records/lib/invoices/prepayment-marker";
import { phoneDigitsKey } from "@/records/lib/customers/phone-digits";

/** Booking statuses that mean the visit happened (`confirmed` comes after completion). */
const DONE_BOOKING_STATUSES = new Set(["completed", "confirmed", "paid_out"]);

export type DirectoryStatus = "recurring" | "recommendation" | "overdue" | "one_time";

export interface DirectoryCustomerRecord {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  createdAt: Date;
}

export interface DirectoryProfileRecord {
  id: string;
  userId: string;
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  user: {
    firstName: string | null;
    lastName: string | null;
    email: string | null;
    phone: string | null;
  };
}

interface DirectoryActivityBase {
  id: string;
  customerId: string | null;
  customerProfileId: string | null;
  customerName: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
  customerAddress: string | null;
  createdAt: Date;
}

export interface DirectoryBookingRecord extends DirectoryActivityBase {
  kind: "booking";
  status: string;
  scheduledAt: Date;
  conversationId: string | null;
}

export interface DirectoryQuoteRecord extends DirectoryActivityBase {
  kind: "quote";
  status: string;
  totalCents: number;
}

export interface DirectoryInvoiceRecord extends DirectoryActivityBase {
  kind: "invoice";
  status: string;
  totalCents: number;
  tipCents: number;
  paidAt: Date | null;
  dueAt: Date | null;
  bookingId: string | null;
  /** Marks a booking page prepayment (see prepayment-marker.ts). */
  sentVia?: string | null;
}

export type DirectoryActivity =
  | DirectoryBookingRecord
  | DirectoryQuoteRecord
  | DirectoryInvoiceRecord;

export interface CustomerDirectoryRow {
  id: string;
  customerId: string | null;
  customerProfileId: string | null;
  identityKind: "crm" | "profile" | "activity";
  name: string;
  email: string | null;
  phone: string | null;
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  status: DirectoryStatus;
  /** Every job: done plus upcoming. */
  jobsCount: number;
  /** Jobs that happened: past or finished bookings, plus invoice-only paid jobs. */
  doneJobsCount: number;
  /** Booked visits still ahead (not finished, scheduled after now). */
  upcomingJobsCount: number;
  lastJobAt: string | null;
  /**
   * When the customer was added: the saved row's createdAt, else their first
   * activity. Recency sorts a customer with no jobs by this, so a new one
   * shows near the top.
   */
  addedAt: string | null;
  totalCents: number;
  tipCents: number;
  unpaidInvoicesCount: number;
  /** Sent, viewed or overdue invoice totals: what this customer owes now. */
  unpaidCents: number;
  conversationId: string | null;
}

export interface CustomerDirectory {
  customers: CustomerDirectoryRow[];
  source: {
    totalCount: number;
    recurringCount: number;
    recommendationCount: number;
    otherCount: number;
  };
}

export function normalizeDirectoryEmail(value: string | null | undefined): string | null {
  return value?.trim().toLowerCase() || null;
}

export function normalizeDirectoryPhone(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  return tryNormalizePhoneStrict(value) ?? phoneDigitsKey(value);
}

/**
 * Union-find over identity nodes. Each group holds at most one CRM customer:
 * two saved customers are two people to the owner even when they share an
 * email or phone (a duplicate the owner added, a family sharing a number), so
 * a union that would join two different CRM customers is refused.
 */
class IdentityGraph {
  private readonly parent = new Map<string, string>();
  private readonly crmByRoot = new Map<string, string>();

  add(node: string, crmCustomerId?: string): void {
    if (!this.parent.has(node)) this.parent.set(node, node);
    if (crmCustomerId) this.crmByRoot.set(this.find(node), crmCustomerId);
  }

  find(node: string): string {
    if (!this.parent.has(node)) this.parent.set(node, node);
    const parent = this.parent.get(node)!;
    if (parent === node) return node;
    const root = this.find(parent);
    this.parent.set(node, root);
    return root;
  }

  union(left: string, right: string): void {
    const leftRoot = this.find(left);
    const rightRoot = this.find(right);
    if (leftRoot === rightRoot) return;
    const leftCrm = this.crmByRoot.get(leftRoot);
    const rightCrm = this.crmByRoot.get(rightRoot);
    if (leftCrm && rightCrm && leftCrm !== rightCrm) return;
    this.parent.set(rightRoot, leftRoot);
    if (!leftCrm && rightCrm) this.crmByRoot.set(leftRoot, rightCrm);
    this.crmByRoot.delete(rightRoot);
  }
}

function contactKeys(identity: { email?: string | null; phone?: string | null }): string[] {
  const email = normalizeDirectoryEmail(identity.email);
  const phone = normalizeDirectoryPhone(identity.phone);
  return [email ? `email:${email}` : null, phone ? `phone:${phone}` : null].filter(
    (value): value is string => value !== null,
  );
}

/** Oldest first, then id, so the same customer owns a shared contact every time. */
export function compareCustomerAge(
  left: { id: string; createdAt: Date },
  right: { id: string; createdAt: Date },
): number {
  const byAge = left.createdAt.getTime() - right.createdAt.getTime();
  return byAge !== 0 ? byAge : left.id.localeCompare(right.id);
}

function latestActivity(activities: DirectoryActivity[]): DirectoryActivity | null {
  return (
    [...activities].sort((a, b) => {
      const aAt = a.kind === "booking" ? a.scheduledAt : a.createdAt;
      const bAt = b.kind === "booking" ? b.scheduledAt : b.createdAt;
      return bAt.getTime() - aAt.getTime();
    })[0] ?? null
  );
}

function activityAddressParts(value: string | null): {
  addressLine1: string | null;
  city: null;
  state: null;
  zip: null;
} {
  return { addressLine1: value?.trim() || null, city: null, state: null, zip: null };
}

/**
 * Builds one customer directory without mutating source records. Explicit IDs
 * are strongest, then normalized phone/email joins orphan activity into the
 * same identity group. Saved customers are never merged with each other: each
 * one keeps its own row, so a customer added a minute ago is listed and
 * searchable under the name it was saved with.
 */
export function reconcileCustomerDirectory(input: {
  customers: DirectoryCustomerRecord[];
  profiles: DirectoryProfileRecord[];
  activities: DirectoryActivity[];
  recommendationPhones?: Iterable<string>;
  now?: Date;
}): CustomerDirectory {
  const graph = new IdentityGraph();
  const customerIds = new Set(input.customers.map((customer) => customer.id));
  const customersByAge = [...input.customers].sort(compareCustomerAge);
  const activityNode = (activity: DirectoryActivity) => `activity:${activity.kind}:${activity.id}`;
  // A record saved against a customer belongs to that customer only. Its
  // contact fields are a copy of the customer's, not a second identity.
  const linkedToCustomer = (activity: DirectoryActivity) =>
    activity.customerId !== null && customerIds.has(activity.customerId);

  // Fixed order, because a record whose links point at two different
  // customers goes to whichever group reaches it first; the database returns
  // rows in no set order.
  const profilesInOrder = [...input.profiles].sort((a, b) => a.id.localeCompare(b.id));
  const activitiesInOrder = [...input.activities].sort(
    (a, b) =>
      a.createdAt.getTime() - b.createdAt.getTime() ||
      activityNode(a).localeCompare(activityNode(b)),
  );

  // Explicit IDs first, so contact matching can never pull a record away
  // from the customer it was saved against.
  for (const customer of customersByAge) graph.add(`customer:${customer.id}`, customer.id);
  for (const profile of profilesInOrder) graph.add(`profile:${profile.id}`);
  for (const activity of activitiesInOrder) {
    const node = activityNode(activity);
    graph.add(node);
    if (linkedToCustomer(activity)) {
      graph.union(`customer:${activity.customerId}`, node);
      // A homeowner profile on a record saved against a customer is that
      // customer's profile, or it shows as an empty row of its own. The
      // graph refuses this if the profile already sits with another customer.
      if (activity.customerProfileId) {
        graph.union(`customer:${activity.customerId}`, `profile:${activity.customerProfileId}`);
      }
    } else if (activity.customerProfileId) {
      graph.union(`profile:${activity.customerProfileId}`, node);
    }
  }

  // Then normalized email/phone. The oldest customer claims a shared contact
  // first; a newer customer with the same email stays its own row.
  for (const customer of customersByAge) {
    for (const key of contactKeys(customer)) graph.union(`customer:${customer.id}`, key);
  }
  for (const profile of profilesInOrder) {
    for (const key of contactKeys(profile.user)) graph.union(`profile:${profile.id}`, key);
  }
  for (const activity of activitiesInOrder) {
    if (linkedToCustomer(activity)) continue;
    const contact = { email: activity.customerEmail, phone: activity.customerPhone };
    for (const key of contactKeys(contact)) graph.union(activityNode(activity), key);
  }

  const groups = new Map<
    string,
    {
      customers: DirectoryCustomerRecord[];
      profiles: DirectoryProfileRecord[];
      activities: DirectoryActivity[];
    }
  >();
  const groupFor = (node: string) => {
    const root = graph.find(node);
    const existing = groups.get(root);
    if (existing) return existing;
    const created = { customers: [], profiles: [], activities: [] };
    groups.set(root, created);
    return created;
  };

  for (const customer of input.customers)
    groupFor(`customer:${customer.id}`).customers.push(customer);
  for (const profile of input.profiles) groupFor(`profile:${profile.id}`).profiles.push(profile);
  for (const activity of input.activities) {
    groupFor(`activity:${activity.kind}:${activity.id}`).activities.push(activity);
  }

  const recommendationPhones = new Set(
    Array.from(input.recommendationPhones ?? [])
      .map(normalizeDirectoryPhone)
      .filter((value): value is string => value !== null),
  );
  const now = input.now ?? new Date();

  const rows = Array.from(groups.values()).map<CustomerDirectoryRow>((group) => {
    const customer = [...group.customers].sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
    )[0];
    const profile = group.profiles[0];
    const latest = latestActivity(group.activities);
    const profileName = profile
      ? `${profile.user.firstName ?? ""} ${profile.user.lastName ?? ""}`.trim()
      : "";
    const activityAddress = activityAddressParts(latest?.customerAddress ?? null);
    const address = customer ?? profile ?? activityAddress;
    const invoices = group.activities.filter(
      (activity): activity is DirectoryInvoiceRecord => activity.kind === "invoice",
    );
    const bookings = group.activities.filter(
      (activity): activity is DirectoryBookingRecord => activity.kind === "booking",
    );
    const paidInvoices = invoices.filter((invoice) => invoice.status === "paid");
    const unpaidInvoices = invoices.filter((invoice) =>
      ["sent", "viewed", "overdue"].includes(invoice.status),
    );
    const hasOverdueInvoice = unpaidInvoices.some(
      (invoice) => invoice.status === "overdue" || (invoice.dueAt !== null && invoice.dueAt < now),
    );
    const activeBookings = bookings.filter((booking) => booking.status !== "cancelled");
    const bookingIds = new Set(activeBookings.map((booking) => booking.id));
    const upcomingJobs = activeBookings.filter(
      (booking) =>
        !DONE_BOOKING_STATUSES.has(booking.status) && booking.scheduledAt.getTime() > now.getTime(),
    ).length;
    // A prepayment is the money for its booking's job, never a job of its
    // own: the job counts (and dates) through the booking.
    const jobInvoices = paidInvoices.filter((invoice) => !isPrepaymentInvoice(invoice));
    const invoiceOnlyJobs = jobInvoices.filter(
      (invoice) => invoice.bookingId === null || !bookingIds.has(invoice.bookingId),
    ).length;
    // "Last job" is the last one that happened. An upcoming visit showed as
    // the last job (a November date in October) and sorted to the top of
    // Recency.
    const latestJobAt = [
      ...activeBookings
        .map((booking) => booking.scheduledAt)
        .filter((at) => at.getTime() <= now.getTime()),
      ...jobInvoices.flatMap((invoice) => (invoice.paidAt ? [invoice.paidAt] : [])),
    ].sort((a, b) => b.getTime() - a.getTime())[0];
    const phone = customer?.phone ?? profile?.user.phone ?? latest?.customerPhone ?? null;
    const recommendation = recommendationPhones.has(normalizeDirectoryPhone(phone) ?? "");
    const status: DirectoryStatus = hasOverdueInvoice
      ? "overdue"
      : paidInvoices.length > 1 || activeBookings.length > 1
        ? "recurring"
        : recommendation
          ? "recommendation"
          : "one_time";
    const id = customer?.id ?? profile?.id ?? latest!.id;
    const addedAt =
      customer?.createdAt ??
      [...group.activities].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0]
        ?.createdAt ??
      null;

    return {
      id,
      customerId: customer?.id ?? null,
      customerProfileId: profile?.id ?? null,
      identityKind: customer ? "crm" : profile ? "profile" : "activity",
      name: customer?.name ?? (profileName || latest?.customerName || "Customer"),
      email: customer?.email ?? profile?.user.email ?? latest?.customerEmail ?? null,
      phone,
      addressLine1: address.addressLine1,
      city: address.city,
      state: address.state,
      zip: address.zip,
      status,
      jobsCount: activeBookings.length + invoiceOnlyJobs,
      doneJobsCount: activeBookings.length + invoiceOnlyJobs - upcomingJobs,
      upcomingJobsCount: upcomingJobs,
      lastJobAt: latestJobAt?.toISOString() ?? null,
      addedAt: addedAt?.toISOString() ?? null,
      totalCents: paidInvoices.reduce((sum, invoice) => sum + invoiceCollectedCents(invoice), 0),
      tipCents: paidInvoices.reduce((sum, invoice) => sum + invoice.tipCents, 0),
      unpaidInvoicesCount: unpaidInvoices.length,
      unpaidCents: unpaidInvoices.reduce((sum, invoice) => sum + invoice.totalCents, 0),
      conversationId:
        activeBookings.find((booking) => booking.conversationId)?.conversationId ?? null,
    };
  });

  const source = rows.reduce<CustomerDirectory["source"]>(
    (summary, row) => {
      summary.totalCount += 1;
      if (row.status === "recurring") summary.recurringCount += 1;
      else if (row.status === "recommendation") summary.recommendationCount += 1;
      else summary.otherCount += 1;
      return summary;
    },
    { totalCount: 0, recurringCount: 0, recommendationCount: 0, otherCount: 0 },
  );

  return { customers: rows, source };
}
