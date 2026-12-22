import { prisma } from "@/records/lib/prisma";
import type { McpContext } from "@/records/lib/mcp/auth";
import { mcpSuccess } from "@/records/lib/mcp/respond";

/** The provider's active service menu: services, packages and add-ons. */
export async function listServices(ctx: McpContext) {
  const [services, packages, addOns] = await Promise.all([
    prisma.providerService.findMany({
      where: { providerProfileId: ctx.providerProfileId, isActive: true, deletedAt: null },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        description: true,
        pricingType: true,
        basePriceCents: true,
        unitLabel: true,
        minimumQuantity: true,
        estimatedDurationMin: true,
        serviceCategory: { select: { name: true } },
        serviceAddOns: { select: { addOnId: true } },
      },
    }),
    prisma.servicePackage.findMany({
      where: { providerProfileId: ctx.providerProfileId, isActive: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: { id: true, name: true, description: true, priceCents: true, isPopular: true },
    }),
    prisma.addOn.findMany({
      where: { providerProfileId: ctx.providerProfileId, isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true, priceCents: true },
    }),
  ]);

  return mcpSuccess({
    summary:
      services.length + packages.length === 0
        ? "No active services on the menu yet."
        : `${services.length} service${services.length === 1 ? "" : "s"}, ${packages.length} package${packages.length === 1 ? "" : "s"}, ${addOns.length} add-on${addOns.length === 1 ? "" : "s"}.`,
    services: services.map((s) => ({
      id: s.id,
      name: s.name,
      category: s.serviceCategory?.name ?? null,
      description: s.description,
      pricingType: s.pricingType,
      priceCents: s.basePriceCents,
      unitLabel: s.unitLabel,
      minimumQuantity: s.minimumQuantity,
      estimatedDurationMin: s.estimatedDurationMin,
      addOnIds: s.serviceAddOns.map((a) => a.addOnId),
    })),
    packages,
    addOns,
  });
}
