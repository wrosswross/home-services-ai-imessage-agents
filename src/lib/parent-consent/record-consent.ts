// Persists the comms-schema legal artifact for parental consent once a
// parent approves on the Village app. Triggered by the same
// `comms/review.parent-consent` event that drives the owner review email
// (src/lib/internal-review/build-emails.ts): this module only cares about
// the `kind: "consent_submitted"` case.
//
// WHY THIS EXISTS:
// `ConsentRecord` (comms schema) is the durable legal record that a parent
// consented to a minor's account. It requires a `consentingActorId` (the
// parent's comms Actor) and a `providerProfileId` (the tenant). Before this
// module, ConsentRecord/ProviderParentLink/Actor rows for the consent
// handshake were never written: only the Village-side `ParentLink` existed.
// This mirrors the idempotent "ensure identity rows" pattern used by
// provision-crew-member.ts.

import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { normalizeEmail } from "@/lib/identity/normalize";
import type { ParentConsentReviewData } from "@/lib/internal-review/build-emails";
import type { ConsentMethod, ParentRelationship } from "@prisma/client";

export type RecordParentConsentResult = {
  status:
    | "recorded"
    | "already_recorded"
    | "skipped_not_consent_submitted"
    | "skipped_missing_data";
  consentRecordId?: string;
};

/**
 * Village's `ParentLink.relationship` (public schema) is
 * parent | guardian | stepparent | other. Comms' `ProviderParentLink.relationship`
 * predates that model and only has mom | dad | guardian | other; there is no
 * gender-neutral "parent" value. Map conservatively rather than guessing a
 * gender: "guardian" and "other" pass through as-is; "parent" (the common
 * case) and "stepparent" fall back to "guardian" and "other" respectively.
 */
function toCommsRelationship(
  relationship: string | null | undefined,
): ParentRelationship {
  switch (relationship) {
    case "guardian":
      return "guardian";
    case "other":
    case "stepparent":
      return "other";
    case "parent":
    default:
      return "guardian";
  }
}

function splitParentName(fullName: string): {
  firstName: string | null;
  lastName: string | null;
} {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: null, lastName: null };
  const [firstName, ...rest] = parts;
  return { firstName, lastName: rest.length > 0 ? rest.join(" ") : null };
}

const DASHBOARD_METHOD: ConsentMethod = "dashboard";

export async function recordParentConsent(
  data: ParentConsentReviewData,
): Promise<RecordParentConsentResult> {
  if (data.kind !== "consent_submitted") {
    return { status: "skipped_not_consent_submitted" };
  }

  const providerProfileId = data.providerProfileId ?? null;
  const parentPhone = data.parentPhone?.trim() || null;

  if (!providerProfileId || !parentPhone) {
    logger.warn("record_parent_consent.skipped_missing_data", {
      hasProviderProfileId: Boolean(providerProfileId),
      hasParentPhone: Boolean(parentPhone),
    });
    return { status: "skipped_missing_data" };
  }

  // Idempotency: Inngest retries (or a re-emitted event) must never create a
  // second legal artifact for the same provider.
  const existing = await prisma.consentRecord.findFirst({
    where: { providerProfileId },
    select: { id: true },
  });
  if (existing) {
    return { status: "already_recorded", consentRecordId: existing.id };
  }

  const { firstName, lastName } = splitParentName(data.parentName);
  const relationship = toCommsRelationship(data.consentRecord?.relationship);
  const obtainedAt = data.consentRecord?.approvedAt
    ? new Date(data.consentRecord.approvedAt)
    : new Date();

  // ── Step 1: ensure a parent Actor ───────────────────────────────────────
  const parentEmailNorm = data.parentEmail
    ? (() => {
        try {
          return normalizeEmail(data.parentEmail);
        } catch {
          return undefined;
        }
      })()
    : undefined;

  let actor = await prisma.actor.findUnique({ where: { phoneE164: parentPhone } });
  if (!actor) {
    actor = await prisma.actor.create({
      data: {
        kind: "parent",
        phoneE164: parentPhone,
        email: parentEmailNorm,
        firstName,
        lastName,
        intakeVersion: 1,
      },
    });
  } else {
    const patch: { firstName?: string; lastName?: string; email?: string } = {};
    if (!actor.firstName && firstName) patch.firstName = firstName;
    if (!actor.lastName && lastName) patch.lastName = lastName;
    if (!actor.email && parentEmailNorm) patch.email = parentEmailNorm;
    if (Object.keys(patch).length > 0) {
      actor = await prisma.actor.update({ where: { id: actor.id }, data: patch });
    }
  }

  // ── Step 2: ensure the ProviderParentLink ───────────────────────────────
  const existingLink = await prisma.providerParentLink.findFirst({
    where: { providerProfileId, parentActorId: actor.id },
  });
  if (!existingLink) {
    const anyActiveLink = await prisma.providerParentLink.findFirst({
      where: { providerProfileId, active: true },
      select: { id: true },
    });
    await prisma.providerParentLink.create({
      data: {
        providerProfileId,
        parentActorId: actor.id,
        relationship,
        isPrimary: !anyActiveLink,
        active: true,
        consentGrantedAt: obtainedAt,
      },
    });
  } else if (!existingLink.active) {
    await prisma.providerParentLink.update({
      where: { id: existingLink.id },
      data: {
        active: true,
        deactivatedAt: null,
        deactivatedBy: null,
        deactivationReason: null,
        consentGrantedAt: obtainedAt,
      },
    });
  }

  // ── Step 3: the ConsentRecord legal artifact itself ─────────────────────
  const texts = data.consentTexts;
  const consentRecord = await prisma.consentRecord.create({
    data: {
      providerProfileId,
      obtainedAt,
      obtainedMethod: DASHBOARD_METHOD,
      consentingActorId: actor.id,
      parentAttestationText:
        texts?.parentAttestationText ??
        "Parent/guardian consent captured via the Village parent-consent web form.",
      providerAttestationText:
        texts?.providerAttestationText ??
        `${data.minorName} agreed to Village's Provider Terms of Service when creating their account.`,
      documentVersion: texts?.documentVersion ?? "unknown",
      artifacts: {
        idPhotoUrl: data.idPhotoUrl ?? null,
        ipAddress: data.consentRecord?.ipAddress ?? null,
        minorName: data.minorName,
        minorEmail: data.minorEmail,
        parentName: data.parentName,
        parentEmail: data.parentEmail,
        parentPhone: data.parentPhone,
      },
    },
  });

  logger.info("record_parent_consent.recorded", {
    providerProfileId,
    actorId: actor.id,
    consentRecordId: consentRecord.id,
  });

  return { status: "recorded", consentRecordId: consentRecord.id };
}
