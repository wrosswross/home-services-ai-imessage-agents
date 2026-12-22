// Emits crew lifecycle events to Inngest so the messaging side's service can
// provision a crew member's comms identity (Actor + CrewMember row). Without
// this, comms has no record that a given phone is crew, so the member's inbound
// replies get misclassified as an unknown homeowner instead of crew_dm.
//
// MIRRORS the fire-and-forget pattern used for booking events
// (src/lib/comms/booking-events.ts): a comms hiccup must never fail the
// underlying crew/dispatch write, so the emit swallows its own errors.

import { inngest } from "@/records/inngest/client";
import { tryNormalizePhoneStrict } from "@/records/lib/auth/phone";

/** Split a free-form display name into a first / last pair for the actor row. */
function splitName(name: string | null | undefined): {
  firstName: string | null;
  lastName: string | null;
} {
  const trimmed = (name ?? "").trim();
  if (!trimmed) return { firstName: null, lastName: null };
  const parts = trimmed.split(/\s+/);
  const firstName = parts[0] ?? null;
  const lastName = parts.length > 1 ? parts.slice(1).join(" ") : null;
  return { firstName, lastName };
}

/**
 * Tell comms that `phone` belongs to a crew member of `providerProfileId`.
 * No-ops (without emitting) when the member has no phone, since comms keys the
 * crew identity off the phone number. Safe to call repeatedly; the comms
 * consumer is idempotent.
 */
export async function emitCrewDispatched(params: {
  providerProfileId: string;
  name: string | null;
  phone: string | null;
}): Promise<void> {
  // Strict, comms-parity normalization: this phone crosses directly into
  // comms' actor identity, so it must match what comms' own normalizer would
  // produce for the same input (see src/lib/auth/phone.ts).
  const phoneE164 = params.phone ? tryNormalizePhoneStrict(params.phone) : null;
  if (!phoneE164) return;

  const { firstName, lastName } = splitName(params.name);

  try {
    await inngest.send({
      name: "comms/crew.dispatched",
      data: {
        providerProfileId: params.providerProfileId,
        phoneE164,
        firstName,
        lastName,
      },
    });
  } catch (err) {
    console.warn("[comms] Failed to emit comms/crew.dispatched:", err);
  }
}

/**
 * Tell comms that `phoneE164` is no longer an active crew member of
 * `providerProfileId` (deactivated, phone cleared, or phone changed away).
 * No-ops when the phone cannot be normalized. Safe to call repeatedly; the
 * comms consumer sets `revokedAt` idempotently.
 */
export async function emitCrewRevoked(params: {
  providerProfileId: string;
  phoneE164: string | null;
}): Promise<void> {
  const phoneE164 = params.phoneE164 ? tryNormalizePhoneStrict(params.phoneE164) : null;
  if (!phoneE164) return;

  try {
    await inngest.send({
      name: "comms/crew.revoked",
      data: {
        providerProfileId: params.providerProfileId,
        phoneE164,
      },
    });
  } catch (err) {
    console.warn("[comms] Failed to emit comms/crew.revoked:", err);
  }
}
