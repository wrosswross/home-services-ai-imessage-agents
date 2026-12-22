// Review-ask dedupe and cadence. public.review_requests is the ledger of
// every ask Village sent (text or email, Village page or external link), so
// one query answers both "already asked for this job" and "asked this
// customer in the last 90 days". The check and the insert run in one
// transaction under advisory locks so two runs for one customer cannot both
// pass the check.

import { Prisma } from "@prisma/client";

import { tryNormalizePhone } from "@/lib/identity/normalize";
import { isImportedRecord } from "@/lib/import/is-imported-record";
import { prismaDirect } from "@/lib/prisma";

export const REVIEW_ASK_COOLDOWN_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

export type ReviewAskIdentity = {
  /** public.customers.id (CRM customer). */
  customerId: string | null;
  /** E.164 when it parses. */
  phone: string | null;
  /** Lowercased. */
  email: string | null;
  /** The job or invoice came in with an import: never ask for a review. */
  imported?: boolean;
};

export type PriorReviewAsk = ReviewAskIdentity & {
  id: string;
  sentAt: Date;
  bookingId: string | null;
  subjectKey: string;
};

export type ReviewAskBlock =
  | { kind: "already_requested_for_job"; lastAskedAt: Date }
  | { kind: "asked_recently"; lastAskedAt: Date }
  | { kind: "imported_record" };

type Db = Pick<Prisma.TransactionClient, "$queryRaw" | "$executeRaw">;

/** Stable per-job key stored in review_requests.conversation_id. */
export function reviewSubjectKey(opts: {
  bookingId?: string | null;
  invoiceId?: string | null;
}): string {
  return opts.bookingId ? `booking:${opts.bookingId}` : `invoice:${opts.invoiceId}`;
}

export function normalizeAskPhone(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  return tryNormalizePhone(trimmed) ?? trimmed;
}

export function normalizeAskEmail(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim().toLowerCase();
  return trimmed ? trimmed : null;
}

/**
 * Same customer? CRM customer id when both sides have one, else phone, else
 * email. A shared household phone does not merge two CRM customers.
 */
export function sameReviewCustomer(a: ReviewAskIdentity, b: ReviewAskIdentity): boolean {
  if (a.customerId && b.customerId) return a.customerId === b.customerId;
  if (a.phone && b.phone) return a.phone === b.phone;
  if (a.email && b.email) return a.email === b.email;
  return false;
}

/**
 * Advisory lock keys for this customer, one per known identifier, sorted so
 * two runs always take them in the same order.
 */
export function reviewAskLockKeys(tenantId: string, identity: ReviewAskIdentity): string[] {
  const keys = [
    identity.customerId ? `${tenantId}:customer:${identity.customerId}` : null,
    identity.phone ? `${tenantId}:phone:${identity.phone}` : null,
    identity.email ? `${tenantId}:email:${identity.email}` : null,
  ].filter((key): key is string => Boolean(key));
  return keys.sort();
}

/** Pure decision over prior asks, newest first. */
export function findReviewAskBlock(opts: {
  priors: PriorReviewAsk[];
  bookingId: string | null;
  subjectKey: string;
  identity: ReviewAskIdentity;
  now: Date;
}): ReviewAskBlock | null {
  const sameJob = opts.priors.find(
    (prior) =>
      (opts.bookingId != null && prior.bookingId === opts.bookingId) ||
      prior.subjectKey === opts.subjectKey,
  );
  if (sameJob) {
    return { kind: "already_requested_for_job", lastAskedAt: sameJob.sentAt };
  }

  const since = opts.now.getTime() - REVIEW_ASK_COOLDOWN_DAYS * DAY_MS;
  const recent = opts.priors.find(
    (prior) => prior.sentAt.getTime() > since && sameReviewCustomer(prior, opts.identity),
  );
  if (recent) return { kind: "asked_recently", lastAskedAt: recent.sentAt };
  return null;
}

/**
 * Joins that resolve one customer identity for a job. Used for the current
 * ask and for every prior ask so both sides are built the same way: the
 * job's CRM customer, then the booking, CRM, and app-user contact, then the
 * invoice.
 */
function identityJoins(opts: {
  bookingId: Prisma.Sql;
  invoiceMatch: Prisma.Sql;
  tenantId: Prisma.Sql;
}): Prisma.Sql {
  return Prisma.sql`
    LEFT JOIN public.bookings b
      ON b.id = ${opts.bookingId}
     AND b.provider_profile_id = ${opts.tenantId}
    LEFT JOIN public.customers c ON c.id = b.customer_id
    LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
    LEFT JOIN public.users u ON u.id = cp.user_id
    LEFT JOIN public.invoices inv
      ON ${opts.invoiceMatch}
     AND inv.provider_profile_id = ${opts.tenantId}
    LEFT JOIN LATERAL (
      SELECT bi.customer_id, bi.customer_phone, bi.customer_email
      FROM public.invoices bi
      WHERE b.id IS NOT NULL
        AND bi.booking_id = b.id
        AND bi.provider_profile_id = ${opts.tenantId}
      ORDER BY bi.created_at DESC
      LIMIT 1
    ) binv ON TRUE
  `;
}

const IDENTITY_CUSTOMER_ID = Prisma.sql`COALESCE(b.customer_id, inv.customer_id, binv.customer_id)`;
const IDENTITY_PHONE = Prisma.sql`COALESCE(b.customer_phone, c.phone, u.phone, inv.customer_phone, binv.customer_phone)`;
const IDENTITY_EMAIL = Prisma.sql`COALESCE(b.customer_email, c.email, u.email, inv.customer_email, binv.customer_email)`;

type IdentityRow = {
  customer_id: string | null;
  customer_phone: string | null;
  customer_email: string | null;
};

function toIdentity(row: IdentityRow | undefined): ReviewAskIdentity {
  return {
    customerId: row?.customer_id ?? null,
    phone: normalizeAskPhone(row?.customer_phone),
    email: normalizeAskEmail(row?.customer_email),
  };
}

/** Identity of the customer this ask is for, built like a prior ask's. */
export async function loadReviewAskIdentity(
  db: Pick<Db, "$queryRaw">,
  opts: { tenantId: string; bookingId: string | null; invoiceId: string | null },
): Promise<ReviewAskIdentity> {
  const rows = await db.$queryRaw<Array<IdentityRow & ProvenanceColumns>>(Prisma.sql`
    SELECT
      ${IDENTITY_CUSTOMER_ID} AS customer_id,
      ${IDENTITY_PHONE} AS customer_phone,
      ${IDENTITY_EMAIL} AS customer_email,
      b.source::text AS booking_source,
      b.import_batch_id::text AS booking_import_batch_id,
      inv.source::text AS invoice_source,
      inv.import_batch_id::text AS invoice_import_batch_id
    FROM (SELECT 1) AS one
    ${identityJoins({
      bookingId: Prisma.sql`${opts.bookingId}::uuid`,
      invoiceMatch: Prisma.sql`inv.id = ${opts.invoiceId}::uuid`,
      tenantId: Prisma.sql`${opts.tenantId}::uuid`,
    })}
  `);
  const row = rows[0];
  const imported =
    isImportedRecord({ source: row?.booking_source, importBatchId: row?.booking_import_batch_id }) ||
    isImportedRecord({ source: row?.invoice_source, importBatchId: row?.invoice_import_batch_id });
  return imported ? { ...toIdentity(row), imported } : toIdentity(row);
}

type ProvenanceColumns = {
  booking_source?: string | null;
  booking_import_batch_id?: string | null;
  invoice_source?: string | null;
  invoice_import_batch_id?: string | null;
};

type PriorRow = IdentityRow & {
  id: string;
  sent_at: Date;
  booking_id: string | null;
  conversation_id: string;
};

/**
 * This tenant's asks for this job (any age) plus every ask in the cooldown
 * window, with the customer identity each one was sent to.
 */
export async function loadPriorReviewAsks(
  db: Pick<Db, "$queryRaw">,
  opts: { tenantId: string; bookingId: string | null; subjectKey: string; now: Date },
): Promise<PriorReviewAsk[]> {
  const since = new Date(opts.now.getTime() - REVIEW_ASK_COOLDOWN_DAYS * DAY_MS);
  const rows = await db.$queryRaw<PriorRow[]>(Prisma.sql`
    SELECT
      rr.id,
      rr.sent_at,
      rr.booking_id,
      rr.conversation_id,
      ${IDENTITY_CUSTOMER_ID} AS customer_id,
      COALESCE(NULLIF(rr.customer_phone, ''), ${IDENTITY_PHONE}) AS customer_phone,
      ${IDENTITY_EMAIL} AS customer_email
    FROM public.review_requests rr
    ${identityJoins({
      bookingId: Prisma.sql`rr.booking_id`,
      invoiceMatch: Prisma.sql`rr.booking_id IS NULL
        AND rr.conversation_id LIKE 'invoice:%'
        AND inv.id::text = substring(rr.conversation_id from 9)`,
      tenantId: Prisma.sql`rr.provider_profile_id`,
    })}
    WHERE rr.provider_profile_id = ${opts.tenantId}::uuid
      AND (
        rr.sent_at > ${since}
        OR rr.booking_id = ${opts.bookingId}::uuid
        OR rr.conversation_id = ${opts.subjectKey}
      )
    ORDER BY rr.sent_at DESC
    LIMIT 500
  `);

  return rows.map((row) => ({
    id: row.id,
    sentAt: new Date(row.sent_at),
    bookingId: row.booking_id,
    subjectKey: row.conversation_id,
    ...toIdentity(row),
  }));
}

export type ReviewAskReservation = {
  id: string;
  tenantId: string;
  subjectKey: string;
  bookingId: string | null;
  phone: string | null;
  token: string;
  status: "waiting" | "external";
  now: Date;
  expiresAt: Date;
};

/**
 * Check prior asks and record this one atomically. Returns the block when
 * the customer was already asked; otherwise inserts the row and returns null.
 */
export async function reserveReviewAsk(opts: {
  identity: ReviewAskIdentity;
  reservation: ReviewAskReservation;
}): Promise<ReviewAskBlock | null> {
  const { identity, reservation: r } = opts;
  // Imported history stays silent: no review ask for an imported job or invoice.
  if (identity.imported) return { kind: "imported_record" };
  return prismaDirect.$transaction(async (tx) => {
    for (const key of reviewAskLockKeys(r.tenantId, identity)) {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
    }
    // The job itself is locked too, so a job with no known contact still
    // cannot be asked twice at once.
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`${r.tenantId}:job:${r.subjectKey}`}))`,
    );
    const priors = await loadPriorReviewAsks(tx, {
      tenantId: r.tenantId,
      bookingId: r.bookingId,
      subjectKey: r.subjectKey,
      now: r.now,
    });
    const block = findReviewAskBlock({
      priors,
      bookingId: r.bookingId,
      subjectKey: r.subjectKey,
      identity,
      now: r.now,
    });
    if (block) return block;

    await tx.$executeRaw(Prisma.sql`
      INSERT INTO public.review_requests (
        id, provider_profile_id, conversation_id, booking_id,
        customer_phone, token, status, sent_at, expires_at, created_at
      ) VALUES (
        ${r.id}::uuid,
        ${r.tenantId}::uuid,
        ${r.subjectKey},
        ${r.bookingId}::uuid,
        ${r.phone ?? ""},
        ${r.token},
        ${r.status},
        ${r.now}::timestamptz,
        ${r.expiresAt}::timestamptz,
        ${r.now}::timestamptz
      )
    `);
    return null;
  });
}

/** Remove an ask that never reached the customer. Tenant-scoped. */
export async function releaseReviewAsk(opts: {
  tenantId: string;
  reviewRequestId: string;
}): Promise<void> {
  await prismaDirect.$executeRaw(Prisma.sql`
    DELETE FROM public.review_requests
    WHERE id = ${opts.reviewRequestId}::uuid
      AND provider_profile_id = ${opts.tenantId}::uuid
      AND status IN ('waiting', 'external')
      AND response_review_id IS NULL
  `);
}
