// Database read for the owner's lead alert prefs (kept apart from the pure
// prefs module so previews can render without touching Prisma).

import {
  DEFAULT_LEAD_ALERT_PREFS,
  resolveLeadAlertPrefs,
  type LeadAlertPrefs,
} from "@/lib/lead-alerts/lead-alert-prefs";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

/** Load the tenant's lead alert prefs. Fail-soft: a read error must not cost the alert. */
export async function loadLeadAlertPrefs(tenantId: string): Promise<LeadAlertPrefs> {
  try {
    const row = await prisma.providerPreferences.findUnique({
      where: { tenantId },
      select: { channelPolicy: true },
    });
    return resolveLeadAlertPrefs(row?.channelPolicy);
  } catch (err) {
    logger.warn("lead_alert.prefs_load_failed", { tenantId, err: String(err) });
    return { ...DEFAULT_LEAD_ALERT_PREFS };
  }
}
