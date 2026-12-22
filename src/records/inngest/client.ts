import { EventSchemas, Inngest } from "inngest";

/** Job-site address carried on every booking lifecycle event. */
export interface BookingEventAddress {
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  zip: string;
}

/**
 * One occurrence of a booking. A job that runs Monday through Wednesday is one
 * Booking with three JobDays, and the customer's invite must cover all three ,
 * `scheduledAt` alone only describes the first.
 */
export interface BookingEventDay {
  /** Null for legacy bookings that predate the JobDay table. */
  jobDayId: string | null;
  startsAt: string; // UTC ISO-8601
  durationMin: number; // minutes
}

/**
 * Payload shared by every booking lifecycle event (created / cancelled). It
 * carries everything the messaging side's calendar/ICS layer needs to build an
 * agent-mail calendar invite for the customer. All money-free,
 * all timestamps are UTC ISO-8601.
 */
export interface BookingLifecycleEventData {
  bookingId: string;
  providerProfileId: string;
  customerEmail: string | null;
  scheduledAt: string; // UTC ISO-8601
  durationMin: number; // minutes
  address: BookingEventAddress;
  service: string; // service / category name
  /**
   * Every day of the job, earliest first; one entry for a single-day booking.
   * `scheduledAt` / `durationMin` above mirror `days[0]` and stay for
   * compatibility with consumers that only build a single event.
   */
  days: BookingEventDay[];
  /**
   * Optional edited booking-confirmation SMS. Max 1600 characters after trim.
   * Absent on legacy / fire-and-forget creates. The messaging side uses this only
   * for the immediate confirmation text, never for calendar email or later
   * reminder / status / review templates.
   */
  smsBodyOverride?: string;
}

/** Reschedule additionally reports the prior time so comms can issue an update. */
export interface BookingRescheduledEventData extends BookingLifecycleEventData {
  previousScheduledAt: string | null; // UTC ISO-8601 of the prior time
  /**
   * The owner made this change themselves (e.g. "Looks good" on the weekly
   * route), so the messaging side skips texting them about it. Crew still hear.
   */
  skipProviderNotice?: boolean;
}

type Events = {
  "crew/dispatch.en_route": {
    data: { dispatchId: string };
  };
  "auth/account.deactivated": {
    data: { userId: string };
  };
  "reviews/google.connected": {
    data: { providerProfileId: string; accessToken: string };
  };
  "comms/waitlist.signup": {
    data: { email: string; source: string; submittedAt: string };
  };
  // Emitted by the app when a provider first completes onboarding. The
  // The messaging side service listens for this to auto-provision the provider's
  // AgentMail inbox, channel endpoints, provider actor, and welcome email.
  "comms/provider.onboarded": {
    data: {
      providerProfileId: string;
      slug: string;
      businessName: string;
      // public.users.id of the owner: lets comms link the provider Actor
      // back to the Village account (Actor.linkedUserId).
      ownerUserId: string;
      ownerFirstName: string;
      ownerLastName: string;
      ownerEmail: string;
      ownerPhone: string | null;
      // Optional: a DISTINCT per-provider SMS number. The shared default number
      // must not be sent here because channel_endpoints is unique on
      // (channel, address): comms skips SMS provisioning when this is absent.
      smsNumber?: string | null;
    };
  };
  // Emitted whenever a provider's personal first/last name or business name
  // changes AFTER initial onboarding (comms/provider.onboarded only ever
  // fires once). Keeps the provider's comms Actor row; and therefore the
  // "Owner:" context in the provider_dm system prompt; from going stale.
  "comms/provider.identity-updated": {
    data: {
      providerProfileId: string;
      ownerUserId: string;
      ownerFirstName: string;
      ownerLastName: string;
      businessName: string;
    };
  };
  // Emitted by this app whenever a crew member is added to the roster or
  // assigned to a job. The messaging side's service listens for this to provision
  // the crew member's comms identity (Actor + CrewMember row) so their inbound
  // replies classify as crew_dm and surface in the Crew inbox; instead of
  // being treated as an unknown homeowner. Phone MUST be E.164.
  "comms/crew.dispatched": {
    data: {
      providerProfileId: string;
      phoneE164: string;
      firstName: string | null;
      lastName: string | null;
    };
  };
  // Emitted when a crew member is deactivated or their phone is cleared /
  // changed away. The messaging side sets comms.crew_members.revokedAt so inbound
  // texts from that phone no longer classify as crew_dm. Phone MUST be E.164.
  "comms/crew.revoked": {
    data: {
      providerProfileId: string;
      phoneE164: string;
    };
  };
  // Booking lifecycle events. Emitted by this app whenever a booking
  // is created, rescheduled, or cancelled. The DETERMINISTIC consumer lives in
  // The messaging side (it owns the calendar/ICS libs) and turns these into
  // agent-mail calendar invites for the customer. This app only emits them.
  "comms/booking.created": {
    data: BookingLifecycleEventData;
  };
  "comms/booking.rescheduled": {
    data: BookingRescheduledEventData;
  };
  "comms/booking.cancelled": {
    data: BookingLifecycleEventData;
  };
  // The owner sent this season's renewal asks.
  // The messaging side texts each renewal's ask at its noticeAt and one reminder
  // at remindAt to those who haven't answered. It reads the rows by id.
  "comms/renewals.started": {
    data: {
      providerProfileId: string;
      seasonYear: number;
      renewalIds: string[];
    };
  };
  // Plans that stopped at the renewal deadline with no yes. The messaging side
  // writes the stop into each customer's conversation history and closes
  // the renewal's open Needs You items.
  "comms/renewals.stopped": {
    data: {
      providerProfileId: string;
      renewalIds: string[];
      /** Why each stopped: no answer, a no the owner didn't act on, or held back. */
      stops?: Array<{ renewalId: string; why: "no_answer" | "said_no" | "held_back" }>;
    };
  };
  // Emitted when a booking transitions to completed. The messaging side consumes
  // this to trigger auto review-request flows for the customer.
  // Weekly route: the owner accepted Vinny's week and these
  // plan visits moved. The messaging side texts each customer at the visit's
  // notice_at (5 PM the day before), through its send gateway.
  "comms/route.moves.accepted": {
    data: {
      providerProfileId: string;
      proposalId: string;
      visitIds: string[];
    };
  };
  "comms/job.completed": {
    data: {
      bookingId: string;
      providerProfileId: string;
    };
  };
  // Canonical paid transition. All Village payment entry points converge on
  // recordInvoicePaid(), which emits this stable event for comms-owned receipt
  // delivery. The stable transition id represents the invoice's one terminal
  // unpaid-to-paid transition.
  "comms/invoice.paid": {
    data: {
      invoiceId: string;
      providerProfileId: string;
      paymentTransitionId: string;
    };
  };
  // Internal review notifications consumed by the messaging side and emailed to the
  // Village owner (INTERNAL_REVIEW_EMAIL). These replace the old fragile
  // Resend-based owner notifications. Signed document URLs are generated at
  // emit time and must be long-lived (>= 7 days) so the owner can still open
  // them when they review.
  "comms/review.student-verification": {
    data: {
      studentName: string;
      accountEmail: string;
      schoolName: string;
      studentEmail: string;
      expectedGraduationYear: number | null;
      isMinor: boolean;
      documents: Array<{ label: string; fileName: string; url: string }>;
    };
  };
  "comms/review.trust-document": {
    data: {
      providerName: string;
      accountEmail: string;
      documentLabel: string;
      fileName: string;
      url: string;
    };
  };
  "comms/review.parent-consent": {
    data: {
      kind: "invitation_sent" | "consent_submitted";
      minorName: string;
      minorEmail: string;
      parentName: string;
      parentEmail: string | null;
      parentPhone: string | null;
      // Only for consent_submitted:
      // public.provider_profiles.id: lets the messaging side persist a
      // ConsentRecord (comms schema) against the correct tenant.
      providerProfileId?: string | null;
      idPhotoUrl?: string | null;
      consentRecord?: {
        relationship?: string | null;
        approvedAt?: string | null;
        ipAddress?: string | null;
      } | null;
      // The exact legal attestation text captured at approval time, so the
      // The messaging side ConsentRecord legal artifact matches what was actually
      // shown to the parent/provider rather than drifting from it.
      consentTexts?: {
        parentAttestationText: string;
        providerAttestationText: string;
        documentVersion: string;
      } | null;
    };
  };
  /**
   * Present lifecycle. Village owns the write; the messaging side records and
   * delivers. Receipt HTTP hop remains the customer notice path today.
   */
  "comms/presentation.sent": {
    data: {
      sessionId: string;
      providerProfileId: string;
      customerPhone: string | null;
      token: string;
    };
  };
  "comms/presentation.accepted": {
    data: {
      sessionId: string;
      providerProfileId: string;
      quoteId: string;
      agreementId?: string | null;
      bookingId?: string | null;
      idempotencyKey: string;
    };
  };
  "comms/presentation.declined": {
    data: {
      sessionId: string;
      providerProfileId: string;
    };
  };
  /**
   * Durable retry for handing a new storefront / quote quiz lead to
   * The messaging side after the submit route's inline tries failed. `payload` is
   * the exact POST /api/inbox/storefront-lead body.
   */
  "village/storefront-lead.deliver-retry": {
    data: {
      providerProfileId: string;
      leadId: string;
      payload: Record<string, unknown>;
      lastError?: string;
    };
  };
  /**
   * Charge a completed plan visit invoice to the homeowner's saved card. Sent
   * with event id `autopay-charge:{invoiceId}:{attemptNumber}`
   * so a repeated completion never queues a second charge.
   */
  "village/autopay.charge-requested": {
    data: { invoiceId: string; attemptNumber: number };
  };
  /**
   * Stripe finished itemizing an automatic payout on a provider's connected
   * account. Sent with event id
   * `stripe-payout-lines:{stripePayoutId}` so a redelivered webhook never
   * queues a second capture.
   */
  "village/stripe-payout.reconciled": {
    data: { stripePayoutId: string; stripeAccountId: string };
  };
  /** Retry the messaging side delivery for a ServiceAgreement visit invoice. */
  "village/agreement-invoice.send-retry": {
    data: { invoiceId: string };
  };
  /**
   * Check one Meta lead ads connection now: the daily fan-out, a
   * reconnect (gapSince: the last good check before the stop, so the leads
   * from the gap are pulled in), or a lead fetch Meta refused. Sent with event
   * id `meta-check:{connectionId}:{day or reason}` so a repeat is dropped.
   */
  "village/meta-connection.check": {
    data: {
      connectionId: string;
      trigger: "daily" | "reconnected" | "lead_failed";
      gapSince?: string | null;
    };
  };
  /**
   * Read one Meta connection's ad spend from Ads Insights: the
   * daily fan-out, or the first fetch after a connect (from the connect day).
   * Event id `meta-spend:{connectionId}:{day or reason}` so a repeat is dropped.
   */
  "village/meta-spend.fetch": {
    data: { connectionId: string; trigger: "daily" | "connected" };
  };
  /**
   * Send one Meta connection's due results: Lead, Schedule and
   * Purchase events by Meta lead id. Nudged after a lead, a booking or a
   * payment, by the owner's dataset pick, and daily (event id
   * `meta-results:{connectionId}:{day}`). Debounced per connection.
   */
  "village/meta-results.send": {
    data: { connectionId: string; trigger: "lead" | "booked" | "paid" | "daily" | "owner" };
  };
  /** Send one QuickBooks connection's customers and items, invoices and payments, deposits. */
  "village/quickbooks.sync": {
    data: {
      connectionId: string;
      trigger:
        | "start"
        | "reconnect"
        | "customer_edited"
        | "invoice_sent"
        | "invoice_paid"
        | "invoice_edited"
        | "invoice_voided"
        | "owner_pick"
        | "payout"
        | "hourly"
        | "continue";
    };
  };
  /**
   * Run the data-invariant sweep outside its schedule: after a migration, or
   * when verifying a data fix actually held.
   */
  "village/integrity.sweep-requested": {
    data: { reason?: string };
  };
};

export const inngest = new Inngest({
  id: "village",
  eventKey: process.env.INNGEST_EVENT_KEY,
  schemas: new EventSchemas().fromRecord<Events>(),
});
