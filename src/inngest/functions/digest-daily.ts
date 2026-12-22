// Daily email digest for owners who have it on: yesterday's jobs, money and
// open items. Runs every morning and skips a business with nothing to report.

import { inngest } from "@/inngest/client";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { sendOutboundEmail } from "@/lib/channels/agentmail/outbound";
import { getDailyDigestData } from "@/lib/provider/digest-data";
import { isWorthSendingDailyDigest } from "@/lib/provider/quiet-digest";
import {
  buildDailyDigestBody,
  buildDailyDigestSubject,
} from "@/lib/locale/digest-copy";
import { buildDailyDigestHtml } from "@/lib/locale/digest-html";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";

export const digestDaily = inngest.createFunction(
  { id: "digest-daily", retries: 2 },
  { cron: "0 11 * * *" },
  async ({ step }) => {
    const providers = await step.run("find-providers", async () => {
      return prisma.providerPreferences.findMany({
        where: { proactiveEnabled: true },
        select: {
          tenantId: true,
          channelPolicy: true,
          quietHoursTimezone: true,
        },
      });
    });

    let sent = 0;
    let skippedQuiet = 0;
    for (const prov of providers) {
      const policy = (prov.channelPolicy as Record<string, unknown>)?.email as
        | Record<string, unknown>
        | undefined;
      if (policy?.dailyDigest === false) continue;
      if (!policy?.outboundEnabled) continue;

      const outcome = await step.run(`digest-${prov.tenantId}`, async () => {
        const [data, language] = await Promise.all([
          getDailyDigestData(prov.tenantId, new Date()),
          loadProviderPreferredLanguage(prov.tenantId),
        ]);

        if (!isWorthSendingDailyDigest(data)) {
          logger.info("digest_daily.skipped_quiet", {
            tenantId: prov.tenantId,
          });
          return "skipped_quiet" as const;
        }

        const digestEmail =
          (policy?.digestEmail as string | undefined) ??
          (await getProviderEmail(prov.tenantId));
        if (!digestEmail) {
          // No provider actor email = inbox provisioning never completed for
          // this tenant. Surface it so we can see WHO is being skipped and why,
          // instead of silently no-op'ing. reconcileProviderInboxes backfills it.
          logger.warn("digest_daily.skipped_no_provider_email", {
            tenantId: prov.tenantId,
          });
          return "skipped_no_email" as const;
        }

        const subject = buildDailyDigestSubject(data, language);
        const bodyText = buildDailyDigestBody(data, language);
        const bodyHtml = buildDailyDigestHtml(data, language);

        await sendOutboundEmail({
          tenantId: prov.tenantId,
          toEmail: digestEmail,
          subject,
          bodyText,
          bodyHtml,
          trigger: "daily_digest",
          locale: language,
        });

        return "sent" as const;
      });

      if (outcome === "sent") sent++;
      if (outcome === "skipped_quiet") skippedQuiet++;
    }

    logger.info("digest_daily.complete", {
      sent,
      skippedQuiet,
      total: providers.length,
    });
    return { sent, skippedQuiet };
  },
);

async function getProviderEmail(tenantId: string): Promise<string | null> {
  const actor = await prisma.actor.findFirst({
    where: { tenantId, kind: "provider" },
    select: { email: true },
  });
  return actor?.email ?? null;
}
