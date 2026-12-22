// Weekly email digest for owners who have it on: the last seven days of
// jobs, money and open items. Runs on Monday morning.

import { inngest } from "@/inngest/client";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { sendOutboundEmail } from "@/lib/channels/agentmail/outbound";
import { getWeeklyDigestData } from "@/lib/provider/digest-data";
import {
  buildWeeklyDigestBody,
  buildWeeklyDigestSubject,
} from "@/lib/locale/digest-copy";
import { buildWeeklyDigestHtml } from "@/lib/locale/digest-html";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";

export const digestWeekly = inngest.createFunction(
  { id: "digest-weekly", retries: 2 },
  { cron: "0 11 * * 1" },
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
    for (const prov of providers) {
      const policy = (prov.channelPolicy as Record<string, unknown>)?.email as
        | Record<string, unknown>
        | undefined;
      if (policy?.weeklyDigest === false) continue;
      if (!policy?.outboundEnabled) continue;

      await step.run(`digest-${prov.tenantId}`, async () => {
        const now = new Date();
        const weekEnd = new Date(now);
        weekEnd.setUTCHours(0, 0, 0, 0);
        const weekStart = new Date(weekEnd);
        weekStart.setUTCDate(weekStart.getUTCDate() - 7);

        const [data, language] = await Promise.all([
          getWeeklyDigestData(prov.tenantId, weekStart, weekEnd),
          loadProviderPreferredLanguage(prov.tenantId),
        ]);

        const digestEmail =
          (policy?.digestEmail as string | undefined) ??
          (await getProviderEmail(prov.tenantId));
        if (!digestEmail) {
          logger.warn("digest_weekly.skipped_no_provider_email", {
            tenantId: prov.tenantId,
          });
          return;
        }

        const subject = buildWeeklyDigestSubject(weekStart, weekEnd, language);
        const bodyText = buildWeeklyDigestBody(data, language);
        const bodyHtml = buildWeeklyDigestHtml(data, language);

        await sendOutboundEmail({
          tenantId: prov.tenantId,
          toEmail: digestEmail,
          subject,
          bodyText,
          bodyHtml,
          trigger: "weekly_digest",
          locale: language,
        });
        sent++;
      });
    }

    logger.info("digest_weekly.complete", { sent, total: providers.length });
    return { sent };
  },
);

async function getProviderEmail(tenantId: string): Promise<string | null> {
  const actor = await prisma.actor.findFirst({
    where: { tenantId, kind: "provider" },
    select: { email: true },
  });
  return actor?.email ?? null;
}
