import { prisma } from "@/records/lib/prisma";
import { tryNormalizePhoneStrict } from "@/records/lib/auth/phone";
import { signedCommsFetch } from "@/records/lib/comms/server";
import type { ClientThread } from "@/records/lib/analytics/types";
import type {
  DossierBooking,
  DossierFinancials,
  DossierInvoice,
  DossierQuote,
} from "@/records/lib/customers/view/dossier-types";
import type { Prisma } from "@/records/db/client";
import { phoneDigitsKey } from "@/records/lib/customers/phone-digits";
import {
  compareCustomerAge,
  normalizeDirectoryEmail,
  normalizeDirectoryPhone,
} from "@/records/lib/customers/directory-reconciliation";
import { LISTED_CUSTOMER_WHERE } from "@/records/lib/customers/lead-only";

export { phoneDigitsKey };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export type LinkedProfile = {
  id: string;
  userId: string;
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  user: {
    firstName: string;
    lastName: string | null;
    phone: string | null;
    email: string | null;
  };
};

const PROFILE_SELECT = {
  id: true,
  userId: true,
  addressLine1: true,
  city: true,
  state: true,
  zip: true,
  user: {
    select: {
      firstName: true,
      lastName: true,
      phone: true,
      email: true,
    },
  },
} as const;

/**
 * Soft-link a CustomerProfile from CRM contact fields (phone/email).
 * Matches User by normalized E.164 phone and/or case-insensitive email.
 * same identity keys as `resolveCustomerProfileId`.
 */
export async function findProfileByContact(contact: {
  phone: string | null;
  email: string | null;
}): Promise<LinkedProfile | null> {
  const email = contact.email?.trim().toLowerCase() || null;
  const normalizedPhone = contact.phone ? tryNormalizePhoneStrict(contact.phone) : null;

  if (!email && !normalizedPhone) return null;

  const orFilters: Array<{ email: string } | { phone: string }> = [];
  if (email) orFilters.push({ email });
  if (normalizedPhone) orFilters.push({ phone: normalizedPhone });

  const user = await prisma.user.findFirst({
    where: { OR: orFilters },
    select: { customerProfile: { select: PROFILE_SELECT } },
  });
  return user?.customerProfile ?? null;
}

export type CrmCustomerRow = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  latitude: Prisma.Decimal | null;
  longitude: Prisma.Decimal | null;
  notes: string | null;
  customFields: Prisma.JsonValue;
  referredByCustomerId: string | null;
  referredByLabel: string | null;
  createdAt: Date;
};

export type ActivityIdentity = {
  id: string;
  customerId: string | null;
  customerProfileId: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  addressLine1: string | null;
};

/** Resolve a directory row whose only stable handle is an activity UUID. */
export async function loadActivityIdentity(
  providerProfileId: string,
  id: string,
): Promise<ActivityIdentity | null> {
  const [invoice, quote, booking] = await Promise.all([
    prisma.invoice.findFirst({
      where: { id, providerProfileId },
      select: {
        id: true,
        customerId: true,
        customerProfileId: true,
        customerName: true,
        customerEmail: true,
        customerPhone: true,
        customerAddress: true,
      },
    }),
    prisma.quote.findFirst({
      where: { id, providerProfileId },
      select: {
        id: true,
        customerId: true,
        customerProfileId: true,
        customerName: true,
        customerEmail: true,
        customerPhone: true,
        customerAddress: true,
      },
    }),
    prisma.booking.findFirst({
      where: { id, providerProfileId },
      select: {
        id: true,
        customerId: true,
        customerProfileId: true,
        customerName: true,
        customerEmail: true,
        customerPhone: true,
        addressLine1: true,
      },
    }),
  ]);
  const document = invoice ?? quote;
  if (document) {
    return {
      id: document.id,
      customerId: document.customerId,
      customerProfileId: document.customerProfileId,
      name: document.customerName,
      email: document.customerEmail,
      phone: document.customerPhone,
      addressLine1: document.customerAddress,
    };
  }
  if (!booking) return null;
  return {
    id: booking.id,
    customerId: booking.customerId,
    customerProfileId: booking.customerProfileId,
    name: booking.customerName?.trim() || "Customer",
    email: booking.customerEmail,
    phone: booking.customerPhone,
    addressLine1: booking.addressLine1,
  };
}

const NAME_HONORIFICS = new Set(["mr", "mrs", "ms", "miss", "mx", "dr"]);

const contactNameTokens = (raw: string | null | undefined): string[] =>
  (raw ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    // A phone keyboard types the curly apostrophe ("O’Brien").
    .replace(/[‘’]/g, "'")
    // Any script's letters, so a Cyrillic or Spanish name can match too.
    .replace(/[^\p{L}\p{N}'\s-]/gu, " ")
    .split(/\s+/)
    .filter((token) => token.length > 0 && !NAME_HONORIFICS.has(token));

/**
 * Same person by name, ignoring case: the full name, or first and last when
 * one side has a middle name ("Georgia Ann Whitfield" and "Dana Whitfield").
 */
export function contactNameMatches(
  given: string | null | undefined,
  saved: string | null | undefined,
): boolean {
  const a = contactNameTokens(given);
  const b = contactNameTokens(saved);
  if (a.length === 0 || b.length === 0) return false;
  if (a.join(" ") === b.join(" ")) return true;
  return a.length >= 2 && b.length >= 2 && a[0] === b[0] && a[a.length - 1] === b[b.length - 1];
}

/** Enough rows sharing one email or phone; past this the oldest still wins. */
const CONTACT_MATCH_LIMIT = 50;

/**
 * Soft-link a CRM Customer from a CustomerProfile's phone/email (provider-scoped).
 * Separate customers can share an email or phone (a couple, a property
 * manager). The oldest one owns the contact, unless a name is given and
 * exactly one of them has it.
 */
export async function findCrmByContact(
  providerProfileId: string,
  contact: { phone: string | null; email: string | null; name?: string | null },
): Promise<CrmCustomerRow | null> {
  const email = contact.email?.trim() || null;
  const normalizedPhone = contact.phone ? tryNormalizePhoneStrict(contact.phone) : null;
  const digitKey = phoneDigitsKey(contact.phone);

  const orFilters: Prisma.CustomerWhereInput[] = [];
  if (email) {
    orFilters.push({ email: { equals: email, mode: "insensitive" } });
  }
  if (normalizedPhone) {
    orFilters.push({ phone: normalizedPhone });
  }
  if (contact.phone?.trim()) {
    orFilters.push({ phone: contact.phone.trim() });
  }
  if (digitKey && digitKey.length >= 7) {
    orFilters.push({ phone: { contains: digitKey } });
  }

  if (orFilters.length === 0) return null;

  // Oldest first: the customer who owns a shared contact in the Customers list.
  const where = { providerProfileId, OR: orFilters };
  const orderBy = [{ createdAt: "asc" as const }, { id: "asc" as const }];
  if (!contact.name?.trim()) {
    return prisma.customer.findFirst({ where, orderBy });
  }
  const matches = await prisma.customer.findMany({ where, orderBy, take: CONTACT_MATCH_LIMIT });
  const named = matches.filter((row) => contactNameMatches(contact.name, row.name));
  return named.length === 1 ? named[0]! : (matches[0] ?? null);
}

/**
 * The part of a saved customer's email/phone that may pull in records not
 * saved against them. When an older saved customer has the same email or
 * phone, that contact belongs to the older one (the Customers list groups the
 * same way), so a duplicate added later shows only its own records.
 */
export async function contactOwnedByCustomer(
  providerProfileId: string,
  crm: { id: string; email: string | null; phone: string | null; createdAt: Date },
  /** Defaults to the customer's own; pass a linked profile's to check that instead. */
  contact: { email: string | null; phone: string | null } = crm,
): Promise<{ email: string | null; phone: string | null }> {
  const email = normalizeDirectoryEmail(contact.email);
  const phone = normalizeDirectoryPhone(contact.phone);
  const digitKey = phoneDigitsKey(contact.phone);
  const orFilters: Prisma.CustomerWhereInput[] = [];
  if (email) orFilters.push({ email: { equals: email, mode: "insensitive" } });
  if (contact.phone?.trim()) orFilters.push({ phone: contact.phone.trim() });
  if (digitKey && digitKey.length >= 7) orFilters.push({ phone: { contains: digitKey } });
  if (orFilters.length === 0) return { email: null, phone: null };

  const others = await prisma.customer.findMany({
    where: {
      providerProfileId,
      id: { not: crm.id },
      AND: [LISTED_CUSTOMER_WHERE, { OR: orFilters }],
    },
    select: { id: true, email: true, phone: true, createdAt: true },
  });
  const older = others.filter((other) => compareCustomerAge(other, crm) < 0);
  const emailTaken = older.some((other) => normalizeDirectoryEmail(other.email) === email);
  const phoneTaken = older.some((other) => normalizeDirectoryPhone(other.phone) === phone);
  return {
    email: email && !emailTaken ? contact.email : null,
    phone: phone && !phoneTaken ? contact.phone : null,
  };
}

/**
 * Records saved against a different customer never show here. Contact and
 * profile matches only reach records with no customer of their own.
 */
function onlyUnclaimed<T extends object>(crmCustomerId: string | null, conditions: T[]): T[] {
  return crmCustomerId
    ? conditions.map((condition) => ({ ...condition, customerId: null }) as T)
    : conditions;
}

export async function loadProfileById(id: string): Promise<LinkedProfile | null> {
  if (!isUuid(id)) return null;
  return prisma.customerProfile.findUnique({
    where: { id },
    select: PROFILE_SELECT,
  });
}

const OPEN_BOOKING_STATUSES_EXCLUDED = ["cancelled", "completed", "paid_out"] as const;

function mapBooking(b: {
  id: string;
  status: string;
  scheduledAt: Date;
  quotedAmountCents: number | null;
  conversationId: string | null;
  serviceOffering: { serviceCategory: { name: string } } | null;
}): DossierBooking {
  return {
    id: b.id,
    status: b.status,
    scheduledAt: b.scheduledAt.toISOString(),
    amountCents: b.quotedAmountCents,
    serviceName: b.serviceOffering?.serviceCategory?.name ?? "Job",
    conversationId: b.conversationId,
  };
}

/**
 * Split bookings into open (upcoming, non-terminal) and recent (everything else,
 * newest first). Mirrors the jobs-list "upcoming" filter for open.
 */
export function splitBookings(
  bookings: Array<{
    id: string;
    status: string;
    scheduledAt: Date;
    quotedAmountCents: number | null;
    conversationId: string | null;
    serviceOffering: { serviceCategory: { name: string } } | null;
  }>,
  now: Date = new Date(),
): { openBookings: DossierBooking[]; recentBookings: DossierBooking[] } {
  const open: DossierBooking[] = [];
  const recent: DossierBooking[] = [];
  for (const b of bookings) {
    const mapped = mapBooking(b);
    const isOpen =
      b.scheduledAt >= now &&
      !(OPEN_BOOKING_STATUSES_EXCLUDED as readonly string[]).includes(b.status);
    if (isOpen) open.push(mapped);
    else recent.push(mapped);
  }
  return {
    openBookings: open.slice(0, 20),
    recentBookings: recent.slice(0, 10),
  };
}

/**
 * Financial rollup uses the same rules as GET /api/customers/[id]/detail.
 */
export async function computeProfileFinancials(
  providerProfileId: string,
  customerProfileId: string,
  crmCustomerId: string | null = null,
): Promise<DossierFinancials> {
  // Same rule as the lists below: on a saved customer's screen, a record of
  // the linked profile that was saved against another customer is not theirs.
  const invoiceOwner: Prisma.InvoiceWhereInput = crmCustomerId
    ? { OR: [{ customerId: crmCustomerId }, { customerId: null }] }
    : {};
  const bookingOwner: Prisma.BookingWhereInput = crmCustomerId
    ? {
        OR: [
          { customerId: crmCustomerId },
          { quote: { customerId: crmCustomerId } },
          { customerId: null, NOT: { quote: { is: { customerId: { not: null } } } } },
        ],
      }
    : {};
  const [invoices, bookings] = await Promise.all([
    prisma.invoice.findMany({
      where: { providerProfileId, customerProfileId, ...invoiceOwner },
      select: { totalCents: true, tipCents: true, status: true },
    }),
    prisma.booking.findMany({
      where: { providerProfileId, customerProfileId, ...bookingOwner },
      select: { id: true, status: true },
    }),
  ]);

  const paidInvoices = invoices.filter((inv) => inv.status === "paid");
  const incomeCents = paidInvoices.reduce((s, i) => s + i.totalCents, 0);
  const tipCents = paidInvoices.reduce((s, i) => s + i.tipCents, 0);
  const totalJobs = bookings.filter((b) => b.status === "completed").length;

  const expenseAgg =
    bookings.length > 0
      ? await prisma.jobExpense.aggregate({
          where: {
            providerProfileId,
            bookingId: { in: bookings.map((b) => b.id) },
          },
          _sum: { amountCents: true },
        })
      : { _sum: { amountCents: 0 } };
  const expensesCents = expenseAgg._sum.amountCents ?? 0;

  const unpaidStatuses = new Set(["sent", "viewed", "overdue"]);
  const unpaidInvoicesCount = invoices.filter((inv) => unpaidStatuses.has(inv.status)).length;

  return {
    incomeCents,
    tipCents,
    expensesCents,
    netCents: incomeCents - expensesCents,
    unpaidInvoicesCount,
    totalJobs,
  };
}

export async function loadQuotesAndInvoices(args: {
  providerProfileId: string;
  crmCustomerId: string | null;
  customerProfileId: string | null;
  contact?: { phone: string | null; email: string | null };
}): Promise<{ quotes: DossierQuote[]; invoices: DossierInvoice[] }> {
  const { providerProfileId, crmCustomerId, customerProfileId, contact } = args;

  const quoteOr: Prisma.QuoteWhereInput[] = [];
  const invoiceOr: Prisma.InvoiceWhereInput[] = [];
  if (customerProfileId) {
    quoteOr.push({ customerProfileId });
    invoiceOr.push({ customerProfileId });
  }
  const email = normalizeDirectoryEmail(contact?.email);
  const phone = contact?.phone?.trim() || null;
  const phoneKey = phoneDigitsKey(phone);
  if (email) {
    quoteOr.push({ customerEmail: { equals: email, mode: "insensitive" } });
    invoiceOr.push({ customerEmail: { equals: email, mode: "insensitive" } });
  }
  if (phone) {
    quoteOr.push({ customerPhone: phone });
    invoiceOr.push({ customerPhone: phone });
  }
  if (phoneKey) {
    quoteOr.push({ customerPhone: { endsWith: phoneKey } });
    invoiceOr.push({ customerPhone: { endsWith: phoneKey } });
  }
  const quoteWhereOr = onlyUnclaimed(crmCustomerId, quoteOr);
  const invoiceWhereOr = onlyUnclaimed(crmCustomerId, invoiceOr);
  if (crmCustomerId) {
    quoteWhereOr.unshift({ customerId: crmCustomerId });
    invoiceWhereOr.unshift({ customerId: crmCustomerId });
  }

  if (quoteWhereOr.length === 0) {
    return { quotes: [], invoices: [] };
  }

  const [quotes, invoices] = await Promise.all([
    prisma.quote.findMany({
      where: { providerProfileId, OR: quoteWhereOr },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        status: true,
        totalCents: true,
        token: true,
        createdAt: true,
      },
    }),
    prisma.invoice.findMany({
      where: { providerProfileId, OR: invoiceWhereOr },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        invoiceNumber: true,
        status: true,
        totalCents: true,
        token: true,
        dueAt: true,
        paidAt: true,
        createdAt: true,
      },
    }),
  ]);

  // Dedupe if a row matched both CRM + profile FKs.
  const seenQ = new Set<string>();
  const seenI = new Set<string>();

  return {
    quotes: quotes
      .filter((q) => {
        if (seenQ.has(q.id)) return false;
        seenQ.add(q.id);
        return true;
      })
      .map((q) => ({
        id: q.id,
        status: q.status,
        totalCents: q.totalCents,
        token: q.token,
        createdAt: q.createdAt.toISOString(),
      })),
    invoices: invoices
      .filter((inv) => {
        if (seenI.has(inv.id)) return false;
        seenI.add(inv.id);
        return true;
      })
      .map((inv) => ({
        id: inv.id,
        invoiceNumber: inv.invoiceNumber,
        status: inv.status,
        totalCents: inv.totalCents,
        token: inv.token,
        dueAt: inv.dueAt?.toISOString() ?? null,
        paidAt: inv.paidAt?.toISOString() ?? null,
        createdAt: inv.createdAt.toISOString(),
      })),
  };
}

export async function loadBookingsForDossier(args: {
  providerProfileId: string;
  crmCustomerId: string | null;
  customerProfileId: string | null;
  contact?: { phone: string | null; email: string | null };
}): Promise<{
  openBookings: DossierBooking[];
  recentBookings: DossierBooking[];
  conversationId: string | null;
}> {
  const { providerProfileId, crmCustomerId, customerProfileId, contact } = args;

  const bookingSelect = {
    id: true,
    status: true,
    scheduledAt: true,
    quotedAmountCents: true,
    conversationId: true,
    serviceOffering: {
      select: { serviceCategory: { select: { name: true } } },
    },
  } as const;

  let bookings: Array<{
    id: string;
    status: string;
    scheduledAt: Date;
    quotedAmountCents: number | null;
    conversationId: string | null;
    serviceOffering: { serviceCategory: { name: string } } | null;
  }> = [];

  const softOr: Prisma.BookingWhereInput[] = [];
  if (customerProfileId) softOr.push({ customerProfileId });
  const email = normalizeDirectoryEmail(contact?.email);
  const phone = contact?.phone?.trim() || null;
  const phoneKey = phoneDigitsKey(phone);
  if (email) softOr.push({ customerEmail: { equals: email, mode: "insensitive" } });
  if (phone) softOr.push({ customerPhone: phone });
  if (phoneKey) softOr.push({ customerPhone: { endsWith: phoneKey } });
  // A booking also belongs to a customer through its quote.
  const bookingOr = onlyUnclaimed(crmCustomerId, softOr).map<Prisma.BookingWhereInput>(
    (condition) =>
      crmCustomerId
        ? { ...condition, NOT: { quote: { is: { customerId: { not: null } } } } }
        : condition,
  );
  if (crmCustomerId) {
    bookingOr.unshift({ customerId: crmCustomerId }, { quote: { customerId: crmCustomerId } });
  }

  if (bookingOr.length > 0) {
    bookings = await prisma.booking.findMany({
      where: { providerProfileId, OR: bookingOr },
      orderBy: { scheduledAt: "desc" },
      take: 40,
      select: bookingSelect,
    });
  }

  const { openBookings, recentBookings } = splitBookings(bookings);
  const conversationId = bookings.find((b) => b.conversationId)?.conversationId ?? null;

  return { openBookings, recentBookings, conversationId };
}

/**
 * Fetch comms threads by phone/email (same upstream as /threads, but without
 * requiring a CustomerProfile id. The dossier soft-links contact fields.
 */
export async function fetchThreadsByContact(
  providerProfileId: string,
  contact: { phone: string | null; email: string | null },
): Promise<ClientThread[]> {
  const phone = contact.phone;
  const email = contact.email;
  if (!phone && !email) return [];

  const search = new URLSearchParams();
  if (phone) search.set("phone", phone);
  if (email) search.set("email", email);

  try {
    const upstream = await signedCommsFetch(
      providerProfileId,
      `/api/inbox/customers/threads?${search.toString()}`,
      { method: "GET" },
    );
    if (!upstream.ok) return [];
    const data = (await upstream.json().catch(() => null)) as {
      threads?: unknown;
    } | null;
    return Array.isArray(data?.threads) ? (data.threads as ClientThread[]) : [];
  } catch {
    return [];
  }
}

export function asPlainRecord(value: Prisma.JsonValue): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function profileDisplayName(profile: LinkedProfile): string {
  return `${profile.user.firstName} ${profile.user.lastName ?? ""}`.trim();
}

export type DossierCommsIdentity = {
  commsConversationId: string | null;
  customerActorId: string | null;
};

function pickNewestCommsThreadId(threads: ClientThread[]): string | null {
  const candidates = threads.filter((thread) => isUuid(thread.id));
  if (candidates.length === 0) return null;
  const ranked = [...candidates].sort((a, b) => {
    const aAt = a.lastMessageAt ? Date.parse(a.lastMessageAt) : Number.NaN;
    const bAt = b.lastMessageAt ? Date.parse(b.lastMessageAt) : Number.NaN;
    const aScore = Number.isNaN(aAt) ? 0 : aAt;
    const bScore = Number.isNaN(bAt) ? 0 : bAt;
    return bScore - aScore;
  });
  return ranked[0]?.id ?? null;
}

async function resolveCommsThreadByPhone(
  providerProfileId: string,
  phone: string | null,
): Promise<string | null> {
  const normPhone = phone ? tryNormalizePhoneStrict(phone) : null;
  if (!normPhone) return null;
  const upstream = await signedCommsFetch(providerProfileId, "/api/inbox/threads/resolve", {
    method: "POST",
    body: JSON.stringify({ phones: [normPhone] }),
  });
  if (!upstream.ok) return null;
  const data = (await upstream.json().catch(() => null)) as {
    resolved?: Record<string, string>;
  } | null;
  const resolved = data?.resolved?.[normPhone];
  return typeof resolved === "string" && isUuid(resolved) ? resolved : null;
}

function readContactActorId(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const thread = (payload as { thread?: unknown }).thread;
  if (!thread || typeof thread !== "object") return null;
  const actorId = (thread as { contactActorId?: unknown }).contactActorId;
  return typeof actorId === "string" && isUuid(actorId) ? actorId : null;
}

/**
 * Read-only comms identity for Activity and the Messages hatch.
 * Prefers an existing customer thread id, else phone resolve, then thread
 * detail for `contactActorId`. Email is not used here: threads are already
 * fetched by phone/email, and resolve is phone-keyed. Never uses
 * `Booking.conversationId`. Village does not write `comms.*`.
 */
export async function resolveDossierCommsIdentity(
  providerProfileId: string,
  phone: string | null,
  threads: ClientThread[],
): Promise<DossierCommsIdentity> {
  let commsConversationId: string | null = null;
  try {
    commsConversationId =
      pickNewestCommsThreadId(threads) ??
      (await resolveCommsThreadByPhone(providerProfileId, phone));
  } catch {
    return { commsConversationId: null, customerActorId: null };
  }
  if (!commsConversationId) {
    return { commsConversationId: null, customerActorId: null };
  }

  // Thread detail is best-effort. Keep the validated comms id when this
  // read fails, matching the HTTP !ok path.
  try {
    const upstream = await signedCommsFetch(
      providerProfileId,
      `/api/inbox/threads/${encodeURIComponent(commsConversationId)}`,
      { method: "GET" },
    );
    if (!upstream.ok) {
      return { commsConversationId, customerActorId: null };
    }
    const payload = await upstream.json().catch(() => null);
    return {
      commsConversationId,
      customerActorId: readContactActorId(payload),
    };
  } catch {
    return { commsConversationId, customerActorId: null };
  }
}
