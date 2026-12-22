import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import type { ServiceMenuItem } from "@/lib/provider/provider-data";
import * as providerData from "@/lib/provider/provider-data";
import { resolveCustomerThreadProvider } from "@/lib/tools/homeowner/provider-link";

function formatMenuItem(item: ServiceMenuItem): string {
  const activeTag = item.isActive ? "" : " (inactive)";
  if (item.kind === "offering") {
    const rate =
      item.rateType === "hourly"
        ? `$${(item.rateCents / 100).toFixed(0)}/hr`
        : `$${(item.rateCents / 100).toFixed(0)} flat`;
    const desc = item.description ? ` - ${item.description}` : "";
    return `${item.categoryName} - ${rate}${desc}${activeTag}`;
  }
  const rate =
    item.pricingType === "hourly"
      ? `$${(item.basePriceCents / 100).toFixed(0)}/hr`
      : item.pricingType === "flat"
        ? `$${(item.basePriceCents / 100).toFixed(0)} flat`
        : item.unitLabel
          ? `$${(item.basePriceCents / 100).toFixed(0)}/${item.unitLabel}`
          : `$${(item.basePriceCents / 100).toFixed(0)}`;
  const dur = item.estimatedDurationMin ? ` - ~${item.estimatedDurationMin} min` : "";
  return `${item.name} - ${rate}${dur}${activeTag}`;
}

export const getProviderServiceMenu = createTool({
  name: "get_provider_service_menu",
  description:
    "Read this provider's service menu and list prices. " +
    "Use on linked threads when a customer asks how much something costs. " +
    "Share menu rates as this provider's published prices, not a final quote. " +
    "If you need an exact price or a formal quote, one-off the provider with request_callback. " +
    "Do not only ask in the group.",
  parameters: z.object({
    serviceHint: z
      .string()
      .optional()
      .describe("Optional keyword to filter relevant menu items (e.g. 'wall wash', 'pressure')"),
  }),
  handler: async ({ serviceHint }, _opts): Promise<string> => {
    const ctx = requireCtx();
    const linkedProviderProfileId = await resolveCustomerThreadProvider(ctx);

    if (!linkedProviderProfileId) {
      return "No linked provider on this thread. Use web_research for general market ranges instead.";
    }

    const items = await providerData.getServiceMenu(linkedProviderProfileId);
    if (items.length === 0) {
      return "No services on file yet. Offer request_callback so the provider can put together a quote.";
    }

    const activeItems = items.filter((i) => i.isActive);
    const pool = activeItems.length > 0 ? activeItems : items;

    let filtered = pool;
    if (serviceHint?.trim()) {
      const hint = serviceHint.trim().toLowerCase();
      const matches = pool.filter((item) => {
        const name = item.kind === "offering" ? item.categoryName : item.name;
        return (
          name.toLowerCase().includes(hint) ||
          hint.split(/\s+/).some((w) => name.toLowerCase().includes(w))
        );
      });
      if (matches.length > 0) filtered = matches;
    }

    const lines = filtered.slice(0, 8).map((i) => `  ${formatMenuItem(i)}`);
    return [
      "Provider menu (published rates, final quote may vary with scope):",
      ...lines,
      "",
      "Use these to answer pricing questions. Offer request_callback when they want a formal quote.",
    ].join("\n");
  },
});
