import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import type { ServiceMenuItem } from "@/lib/provider/provider-data";
import * as providerData from "@/lib/provider/provider-data";

function formatMenuItem(item: ServiceMenuItem): string {
  const activeTag = item.isActive ? "" : " (inactive)";
  if (item.kind === "offering") {
    const rate = item.rateType === "hourly"
      ? `$${(item.rateCents / 100).toFixed(0)}/hr`
      : `$${(item.rateCents / 100).toFixed(0)} flat`;
    const desc = item.description ? ` - ${item.description}` : "";
    return `${item.categoryName} - ${rate}${desc}${activeTag}`;
  }
  const rate = item.pricingType === "hourly"
    ? `$${(item.basePriceCents / 100).toFixed(0)}/hr`
    : item.pricingType === "flat"
    ? `$${(item.basePriceCents / 100).toFixed(0)} flat`
    : item.unitLabel
    ? `$${(item.basePriceCents / 100).toFixed(0)}/${item.unitLabel}`
    : `$${(item.basePriceCents / 100).toFixed(0)}`;
  const dur = item.estimatedDurationMin
    ? ` - ~${item.estimatedDurationMin} min`
    : "";
  return `${item.name} - ${rate}${dur}${activeTag}`;
}

export const getServiceMenu = createTool({
  name: "get_service_menu",
  description:
    "List this provider's service offerings and custom service menu items with rates. " +
    "Use when the provider asks about their rates, what they offer, or wants to discuss pricing with a customer.",
  parameters: z.object({}),
  handler: async (_input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const items = await providerData.getServiceMenu(ctx.tenantId);

    if (items.length === 0) {
      return "No services on file yet.";
    }

    const offerings = items.filter((i) => i.kind === "offering");
    const services = items.filter((i) => i.kind === "service");

    const lines: string[] = [];
    if (offerings.length > 0) {
      lines.push("Service offerings:");
      lines.push(...offerings.map((i) => `  ${formatMenuItem(i)}`));
    }
    if (services.length > 0) {
      if (lines.length > 0) lines.push("");
      lines.push("Service menu:");
      lines.push(...services.map((i) => `  ${formatMenuItem(i)}`));
    }
    return lines.join("\n");
  },
});
