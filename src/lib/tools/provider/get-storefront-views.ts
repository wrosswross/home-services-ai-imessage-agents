import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import {
  buildPageViewsChart,
  getStorefrontPageViewsDaily,
} from "@/lib/provider/analytics-chart-data";
import { buildChartWindow } from "@/lib/provider/chart-windows";
import { topCountDayLines } from "@/lib/tools/shared/chart-prose";
import {
  toolResultWithUi,
  type ToolHandlerResult,
} from "@/lib/tools/shared/tool-ui-output";

export const getStorefrontViews = createTool({
  name: "get_storefront_views",
  description:
    "Chart storefront page views over a time window. " +
    "Use when the provider asks about page views, storefront traffic, or visits.",
  parameters: z.object({
    window: z.enum(["this_week", "this_month", "last_30_days"]).default("last_30_days"),
  }),
  handler: async ({ window }, _opts): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    const chartWindow = buildChartWindow(window, new Date());
    const daily = await getStorefrontPageViewsDaily(ctx.tenantId, chartWindow);
    const total = daily.reduce((s, d) => s + d.views, 0);

    if (total === 0) {
      return `No storefront page views recorded for ${chartWindow.label}.`;
    }

    const lines = [
      `Storefront page views for ${chartWindow.label}: ${total.toLocaleString("en-US")} total.`,
      ...topCountDayLines(daily.map((d) => ({ day: d.day, count: d.views }))),
    ];

    return toolResultWithUi(lines.join("\n"), buildPageViewsChart(chartWindow, daily));
  },
});
