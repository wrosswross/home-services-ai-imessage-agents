// Monthly email digest for owners who have it on: last month's numbers next
// to the month before. Runs on the 1st.

import { inngest } from "@/inngest/client";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { sendOutboundEmail } from "@/lib/channels/agentmail/outbound";
import { getMonthlyDigestData } from "@/lib/provider/digest-data";
import {
  buildMonthlyDigestBody,
  buildMonthlyDigestSubject,
} from "@/lib/locale/digest-copy";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";

export const digestMonthly = inngest.createFunction(
  { id: "digest-monthly", retries: 2 },
  { cron: "0 13 1 * *" },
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
      if (policy?.monthlyDigest === false) continue;
      if (!policy?.outboundEnabled) continue;

      await step.run(`digest-${prov.tenantId}`, async () => {
        const now = new Date();
        const monthEnd = new Date(
          Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
        );
        const monthStart = new Date(
          Date.UTC(monthEnd.getUTCFullYear(), monthEnd.getUTCMonth() - 1, 1),
        );
        const priorMonthStart = new Date(
          Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() - 1, 1),
        );
        const priorMonthEnd = new Date(monthStart);

        const [data, language] = await Promise.all([
          getMonthlyDigestData(
            prov.tenantId,
            monthStart,
            monthEnd,
            priorMonthStart,
            priorMonthEnd,
          ),
          loadProviderPreferredLanguage(prov.tenantId),
        ]);

        const digestEmail =
          (policy?.digestEmail as string | undefined) ??
          (await getProviderEmail(prov.tenantId));
        if (!digestEmail) {
          logger.warn("digest_monthly.skipped_no_provider_email", {
            tenantId: prov.tenantId,
          });
          return;
        }

        const subject = buildMonthlyDigestSubject(monthStart, language);
        const bodyText = buildMonthlyDigestBody(data, monthStart, language);

        await sendOutboundEmail({
          tenantId: prov.tenantId,
          toEmail: digestEmail,
          subject,
          bodyText,
          trigger: "monthly_digest",
        });
        sent++;
      });
    }

    logger.info("digest_monthly.complete", { sent, total: providers.length });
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
