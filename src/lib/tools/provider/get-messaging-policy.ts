import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { formatMessagingPolicyForAgent } from "@/lib/messaging/messaging-policy-snapshot";
import { prisma } from "@/lib/prisma";
import { buildPreferencesView } from "@/lib/provider/apply-preferences-patch";
import { ensureProviderPreferences } from "@/lib/provider/provider-preferences";
import { appNavPath } from "@/lib/village/app-nav";

export const getMessagingPolicy = createTool({
  name: "get_messaging_policy",
  description:
    "Answer 'what are you sending my customers?' with this provider's resolved customer-messaging policy. " +
    `Same catalog and on/off/channel/timing truth as ${appNavPath("customerMessaging")} in the app. ` +
    "Call this instead of guessing from memory. Includes quiet hours and the master messaging switch.",
  parameters: z.object({}),
  handler: async (_input, _opts): Promise<string> => {
    const ctx = requireCtx();
    await ensureProviderPreferences(ctx.tenantId);
    const row = await prisma.providerPreferences.findUnique({
      where: { tenantId: ctx.tenantId },
      select: {
        preferredLanguage: true,
        proactiveEnabled: true,
        quietHoursStart: true,
        quietHoursEnd: true,
        quietHoursTimezone: true,
        toolPolicy: true,
        channelPolicy: true,
      },
    });
    if (!row) {
      return "No messaging settings are on file for this account yet.";
    }
    const view = buildPreferencesView(row);
    return formatMessagingPolicyForAgent({
      view,
      channelPolicy: row.channelPolicy,
    });
  },
});
