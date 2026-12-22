// Put an agent-booked visit on the Village calendar. Village owns public.bookings
// and job_days, so this asks Village to create or move the job
// through the records routes instead of inserting rows here. Village writes the
// booking and its first job day in one transaction, which is what makes the job
// show on the calendar (the old direct insert never wrote a job day).

import { logger } from "@/lib/logger";
import {
  findExistingCustomerProfileId,
  lookupCustomerFromCrm,
} from "@/lib/provider/provider-data";
import {
  findPriorBookingForInvite,
  resolveProviderServiceForInvite,
} from "@/lib/provider/public-write";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { instantToWallClock } from "@/lib/scheduling/wall-clock";
import {
  createJob,
  getJobVisibility,
  readExistingJob,
  readIssues,
  recordsEditKey,
  recordsIdempotencyKey,
  updateJob,
  type CreateJobInput,
  type RecordsError,
} from "@/lib/village/records-client";
import { describeJobAsk } from "@/lib/calendar/job-ask";

export type SyncBookingFromInviteInput = {
  tenantId: string;
  /** When set (facts.booking_id or dashboard-linked job), move it instead of creating. */
  existingBookingId?: string | null;
  title: string;
  startIso: string;
  durationMinutes: number;
  attendeeEmails: string[];
  location?: string;
  description?: string;
  /** Known customer (e.g. the homeowner in a group), preferred over a CRM guess. */
  customerName?: string | null;
  customerPhone?: string | null;
  /** Pass when the caller already resolved it; otherwise resolved here. */
  customerId?: string | null;
  customerProfileId?: string | null;
  /** The provider's zone when the caller has it; looked up otherwise. */
  timezone?: string | null;
  /** The owner's words for the work ("moving help"); Village maps it to the menu. */
  serviceText?: string | null;
  priceCents?: number | null;
  /** The owner already answered Village's question about the time or length. */
  confirmUnusual?: boolean;
  /** The owner said book it anyway next to the customer's other job. */
  confirmDuplicate?: boolean;
  /** The customer agreed to move a slot they picked themselves. */
  acceptedConsent?: boolean;
  /** Scopes the idempotency key to the thread that asked. */
  conversationId?: string | null;
  /** The caller filled in 60 minutes itself; keep the job's own length. */
  durationWasDefaulted?: boolean;
  /**
   * existingBookingId came from thread facts, not from the owner or an earlier
   * result. A guess that turns out to be another customer's job is dropped.
   */
  existingIsGuess?: boolean;
};

export type SyncBookingResult =
  | { status: "saved"; bookingId: string; created: boolean; calendarVisible: boolean }
  /** Village wants the owner to confirm something first. Nothing was written. */
  | { status: "ask"; code: RecordsError["code"]; message: string; existingBookingId: string | null }
  | { status: "failed"; message: string };

/** Derive a display name from invite title / attendees (mirrors reschedule labels). */
export function customerNameFromInvite(
  title: string,
  attendeeEmails: string[],
): string {
  const fromTitle = (title.split("<>")[0] ?? title)
    .replace(/^Quote visit\s*-?\s*/i, "")
    .replace(/\s+with\s+.+$/i, "")
    .trim();
  if (fromTitle && fromTitle.toLowerCase() !== "service appointment") {
    return fromTitle.slice(0, 100);
  }
  const local = attendeeEmails[0]?.split("@")[0]?.replace(/[._]/g, " ").trim();
  return (local || "Customer").slice(0, 100);
}

const firstName = (name: string | null | undefined): string =>
  (name ?? "").split("<>")[0]!.trim().split(/\s+/)[0]?.toLowerCase().replace(/[^a-z]/g, "") ?? "";

function failed(res: RecordsError, what: string): SyncBookingResult {
  logger.warn("sync_booking_from_invite.village_refused", {
    what,
    status: res.status,
    code: res.code,
  });
  return { status: "failed", message: res.error };
}

function asked(
  res: RecordsError,
  timezone: string,
  action: "book" | "move",
  requestedAt: string,
): SyncBookingResult | null {
  if (res.code !== "needs_confirmation" && res.code !== "possible_duplicate" && res.code !== "fixed_time_locked") {
    return null;
  }
  const existing = readExistingJob(res.body);
  return {
    status: "ask",
    code: res.code,
    message: describeJobAsk({
      code: res.code,
      issues: readIssues(res.body),
      existing,
      timezone,
      action,
      requestedAt,
    }),
    existingBookingId: existing?.bookingId ?? null,
  };
}

/**
 * The service to book: what the owner said, else the customer's last job when
 * it is still on the menu, else the provider's only active service. Never an
 * arbitrary one (the "Junk Removal for a moving job" bug).
 */
async function pickService(
  input: SyncBookingFromInviteInput,
  ids: { customerId: string | null; customerProfileId: string | null; phone: string | null; email: string | null },
): Promise<{ service: Pick<CreateJobInput, "providerServiceId" | "customServiceName" | "serviceText">; priceCents?: number }> {
  const said = input.serviceText?.trim() || (input.title.includes("<>") ? "" : input.title.trim());
  if (said) return { service: { serviceText: said } };

  const prior = await findPriorBookingForInvite(input.tenantId, ids).catch(() => null);
  if (prior?.active_service_id) {
    return {
      service: { providerServiceId: prior.active_service_id },
      ...(prior.quoted_amount_cents != null ? { priceCents: prior.quoted_amount_cents } : {}),
    };
  }
  if (prior?.custom_service_name) {
    return {
      service: { customServiceName: prior.custom_service_name },
      ...(prior.quoted_amount_cents != null ? { priceCents: prior.quoted_amount_cents } : {}),
    };
  }
  const only = await resolveProviderServiceForInvite(input.tenantId, null).catch(() => ({ id: null }));
  if (only.id) return { service: { providerServiceId: only.id } };
  return { service: { customServiceName: "Appointment" } };
}

/** Create or move the Village job behind a calendar invite. */
export async function syncBookingFromCalendarInvite(
  input: SyncBookingFromInviteInput,
): Promise<SyncBookingResult> {
  const startInstant = new Date(input.startIso);
  if (Number.isNaN(startInstant.getTime())) {
    logger.warn("sync_booking_from_invite.invalid_start", { startIso: input.startIso });
    return { status: "failed", message: "That start time could not be read." };
  }
  // The invite carries a real instant; Village stores the provider's clock face
  // in UTC digits, so a 9 AM ET job is sent as 09:00Z.
  const timezone = input.timezone?.trim() || (await getProviderTimezone(input.tenantId));
  const scheduledAt = instantToWallClock(startInstant, timezone).toISOString();
  const durationMin = Math.max(15, Math.min(1440, Math.round(input.durationMinutes) || 60));

  let existingId = input.existingBookingId?.trim() || null;
  if (existingId) {
    const current = await getJobVisibility(input.tenantId, existingId);
    if (current.ok) {
      const job = current.job;
      const wanted = firstName(input.customerName);
      const onJob = firstName(job.customerName);
      if (wanted && onJob && wanted !== onJob) {
        logger.warn("sync_booking_from_invite.customer_mismatch", { bookingId: existingId });
        if (!input.existingIsGuess) {
          return {
            status: "failed",
            message: `that booking is ${job.customerName}'s job, not ${input.customerName}'s`,
          };
        }
        existingId = null;
      } else if (
        job.scheduledAt === scheduledAt &&
        (input.durationWasDefaulted || job.durationMin === durationMin)
      ) {
        // Nothing to move (an invite for a job create_job just made).
        return { status: "saved", bookingId: existingId, created: false, calendarVisible: job.calendarVisible };
      }
    }
  }

  if (existingId) {
    const moved = await updateJob(
      input.tenantId,
      existingId,
      {
        scheduledAt,
        ...(input.durationWasDefaulted ? {} : { durationMin }),
        ...(input.confirmUnusual ? { confirmUnusual: true } : {}),
        ...(input.acceptedConsent ? { acceptedConsent: true } : {}),
      },
      recordsEditKey("jobs.update"),
    );
    if (moved.ok) {
      return {
        status: "saved",
        bookingId: existingId,
        created: false,
        calendarVisible: moved.job.calendarVisible,
      };
    }
    return asked(moved, timezone, "move", scheduledAt) ?? failed(moved, "update");
  }

  const customerName =
    input.customerName?.trim() || customerNameFromInvite(input.title, input.attendeeEmails);
  const customerEmail = input.attendeeEmails[0] ?? null;
  let customerPhone: string | null = input.customerPhone?.trim() || null;
  let customerId: string | null = input.customerId?.trim() || null;
  let address: CreateJobInput["address"] | undefined;

  try {
    const crmHits = await lookupCustomerFromCrm(input.tenantId, {
      ...(customerEmail ? { email: customerEmail } : {}),
      name: customerName,
    });
    const hit = crmHits.length === 1 ? crmHits[0] : undefined;
    if (hit) {
      customerPhone = customerPhone ?? hit.phone;
      customerId = customerId ?? hit.crmCustomerId;
      if (hit.addressLine1) {
        address = {
          line1: hit.addressLine1,
          ...(hit.city ? { city: hit.city } : {}),
          ...(hit.state ? { state: hit.state } : {}),
          ...(hit.zip && /^\d{5}$/.test(hit.zip) ? { zip: hit.zip } : {}),
        };
      }
    }
  } catch (err) {
    logger.warn("sync_booking_from_invite.crm_lookup_failed", { err: String(err) });
  }
  if (!address && input.location?.trim()) address = { line1: input.location.trim().slice(0, 200) };

  let customerProfileId: string | null = input.customerProfileId?.trim() || null;
  if (!customerProfileId) {
    customerProfileId = await findExistingCustomerProfileId({
      email: customerEmail,
      phone: customerPhone,
    }).catch(() => null);
  }

  const { service, priceCents } = await pickService(input, {
    customerId,
    customerProfileId,
    phone: customerPhone,
    email: customerEmail,
  });

  const body: CreateJobInput = {
    customerName,
    ...(customerId ? { customerId } : {}),
    ...(customerPhone ? { customerPhone } : {}),
    ...(customerEmail ? { customerEmail } : {}),
    ...service,
    scheduledAt,
    durationMin,
    ...(input.priceCents != null
      ? { priceCents: input.priceCents }
      : priceCents != null
        ? { priceCents }
        : {}),
    ...(input.description?.trim() ? { customerNotes: input.description.trim().slice(0, 1000) } : {}),
    ...(address ? { address } : {}),
    ...(input.confirmUnusual ? { confirmUnusual: true } : {}),
    ...(input.confirmDuplicate ? { confirmDuplicate: true } : {}),
  };

  const created = await createJob(
    input.tenantId,
    body,
    recordsIdempotencyKey("jobs.create", { conversationId: input.conversationId ?? null, ...body }),
  );
  if (created.ok) {
    return {
      status: "saved",
      bookingId: created.job.bookingId,
      created: true,
      calendarVisible: created.job.calendarVisible,
    };
  }
  return asked(created, timezone, "book", scheduledAt) ?? failed(created, "create");
}
