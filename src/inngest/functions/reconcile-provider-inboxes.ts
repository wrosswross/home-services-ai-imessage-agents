// Self-healing backfill for provider comms provisioning.
//
// Why this exists: provisioning is normally kicked off by the records side
// emitting `comms/provider.onboarded` exactly once, fire-and-forget, when a
// provider finishes onboarding. If that single cross-app event is ever dropped
// (e.g. a missing/!= INNGEST_EVENT_KEY on the app deployment, a transient
// network failure, or the emit being gated behind isNewProvider), the provider
// silently never gets preferences, an actor, or a welcome.
//
// This cron scans for providers whose setup never finished and re-emits
// `comms/provider.onboarded` for each. provisionProviderInbox is idempotent
// (upserts plus per-channel sent markers), so re-emitting never double-sends.
//
// "Finished" means preferences exist and the welcome went out on the channel
// the owner can receive: email for a real address, text for a phone-only owner
// (placeholder email). An own email inbox is not part of it: providers send
// through the shared Village sender and setup no longer creates
// inboxes.

import { Prisma } from "@prisma/client";

import { inngest } from "@/lib/inngest";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { PLACEHOLDER_DOMAIN } from "@/lib/identity/placeholder-email";
import { sendUnprovisionedProviderAlert } from "@/lib/internal-review/send";

// Cap how many providers we provision per run so a large backfill warms up
// gradually (each provisioning sends a welcome email) rather than blasting
// dozens of welcomes in one tick. The cron runs every 6 hours; it is only a
// backstop for a dropped onboarding event, which provisions right away.
const BATCH_LIMIT = 10;

const PLACEHOLDER_PATTERN = `%@${PLACEHOLDER_DOMAIN}`;

interface UnprovisionedProviderRow {
  provider_profile_id: string;
  slug: string;
  business_name: string;
  owner_user_id: string;
  owner_first_name: string | null;
  owner_last_name: string | null;
  owner_email: string;
  owner_phone: string | null;
  created_at: Date;
}

/**
 * Best-effort E.164 normalization to match what the records side emits
 * (`toE164(phone)`), so the provider actor's phoneE164 lines up across paths.
 * Returns null when we cannot confidently format a number.
 *
 * Delegates to the shared normalizer. This used to be a second, subtly
 * different implementation; the two drifted and the shared one mangled bare
 * 11-digit NANP numbers into "+11...". Keep exactly one set of rules.
 */
export function normalizeE164(raw: string | null): string | null {
  if (!raw) return null;
  return tryNormalizePhone(raw);
}

export const reconcileProviderInboxes = inngest.createFunction(
  { id: "reconcile-provider-inboxes", retries: 2 },
  { cron: "0 */6 * * *" },
  async ({ step }) => {
    // Providers with a profile + login email + reserved slug whose setup never
    // finished (see the header for what finished means). There is no
    // onboarding-complete filter: the app's emit guard
    // (emitProviderOnboardedIfNeeded) fires as soon as a slug is first
    // assigned, so this sweep matches that.
    //
    // A provider_profiles row exists only for providers (1:1 optional child of
    // users), so the JOIN already means "this user is a provider."
    //
    // pp.slug IS NOT NULL mirrors the app-side gate: the app never emits for a
    // provider without a slug, so they are not ready yet, not a gap.
    const pending = await step.run("find-unprovisioned", async () => {
      const rows = await prisma.$queryRaw<UnprovisionedProviderRow[]>(Prisma.sql`
        SELECT pp.id           AS provider_profile_id,
               pp.slug         AS slug,
               pp.business_name AS business_name,
               u.id            AS owner_user_id,
               u.first_name    AS owner_first_name,
               u.last_name     AS owner_last_name,
               u.email         AS owner_email,
               u.phone         AS owner_phone,
               pp.created_at   AS created_at
        FROM public.provider_profiles pp
        JOIN public.users u ON u.id = pp.user_id
        LEFT JOIN comms.provider_preferences pr
          ON pr.tenant_id = pp.id
        WHERE pp.slug IS NOT NULL
          AND u.email IS NOT NULL
          AND u.email <> ''
          AND (
            pr.tenant_id IS NULL
            -- Real address: the welcome email never went out.
            OR (lower(u.email) NOT LIKE ${PLACEHOLDER_PATTERN} AND pr.welcome_sent_at IS NULL)
            -- Phone-only owner: no email ever goes to a placeholder, so the
            -- welcome text is theirs (Oct 30 2026: qa-lawnboys was re-emitted
            -- and alerted every hour on the old inbox rule).
            OR (lower(u.email) LIKE ${PLACEHOLDER_PATTERN} AND pr.welcome_sms_sent_at IS NULL)
          )
        ORDER BY pp.created_at DESC NULLS LAST
        LIMIT ${BATCH_LIMIT}
      `);

      return rows.map((r) => ({ ...r, created_at: r.created_at.toISOString() }));
    });

    if (pending.length === 0) {
      logger.info("reconcile_inboxes.none_pending", {});
      return { reconciled: 0 };
    }

    // Re-emit the onboarding event for each. provisionProviderInbox is idempotent,
    // so this safely provisions the missing inbox/endpoints/actor/prefs and only
    // sends a welcome if welcomeSentAt is still null.
    await step.sendEvent(
      "re-emit-provider-onboarded",
      pending.map((p) => ({
        name: "comms/provider.onboarded" as const,
        data: {
          providerProfileId: p.provider_profile_id,
          slug: p.slug,
          businessName: p.business_name,
          ownerUserId: p.owner_user_id,
          ownerFirstName: p.owner_first_name ?? "",
          ownerLastName: p.owner_last_name ?? "",
          ownerEmail: p.owner_email,
          ownerPhone: normalizeE164(p.owner_phone),
        },
      })),
    );

    logger.info("reconcile_inboxes.reemitted", {
      count: pending.length,
      tenantIds: pending.map((p) => p.provider_profile_id),
    });

    // Every provider this sweep finds is, by definition, a case where the
    // app's one-shot emit on onboarding completion should have fired but
    // didn't (or failed). That is worth a human looking at, so flag it via the
    // same internal-review email pattern used for other owner-facing alerts
    // rather than silently self-healing. Batched into a single email per run
    // (not one per provider) so a large backlog can't flood the owner's inbox.
    await step.run("send-unprovisioned-alert", async () => {
      await sendUnprovisionedProviderAlert({
        providers: pending.map((p) => ({
          providerProfileId: p.provider_profile_id,
          slug: p.slug,
          ownerEmail: p.owner_email,
          createdAt: p.created_at,
        })),
      });
    });

    return { reconciled: pending.length };
  },
);
