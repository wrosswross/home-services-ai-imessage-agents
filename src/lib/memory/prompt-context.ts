import { prisma } from "@/lib/prisma";
import { loadMemorySummary } from "./consolidate";

const DIRECTIVES_TAKE = 20;

export type DirectivesContextOpts = {
  /** When set, include specific_customer directives that match this actor or name. */
  customerActorId?: string | null;
  customerName?: string | null;
};

/**
 * Build the customer memory context section for injection into a system prompt.
 * Returns null if no memory exists for this customer.
 */
export async function buildCustomerMemoryContext(
  tenantId: string,
  customerActorId: string,
  customerName: string,
): Promise<string | null> {
  const summary = await loadMemorySummary(tenantId, customerActorId);

  if (summary) {
    return `## Context: ${customerName}\n\n${summary}`;
  }

  // Fall back to raw entries when no consolidated summary exists yet
  const entries = await prisma.customerMemoryEntry.findMany({
    where: { tenantId, customerActorId, validUntil: null },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: {
      category: true,
      content: true,
      writtenBy: true,
      confidence: true,
      bookingId: true,
      propertyKey: true,
      crewMemberId: true,
    },
  });

  if (entries.length === 0) return null;

  const hasCustomerSourced = entries.some((e) => e.writtenBy === "customer");
  const lines = entries
    .map((e) => {
      const provenance =
        e.writtenBy === "customer"
          ? "customer"
          : e.writtenBy === "provider"
            ? "provider"
            : "system";
      const links: string[] = [];
      if (e.bookingId) links.push(`booking:${e.bookingId.slice(0, 8)}`);
      if (e.propertyKey) links.push(`property:${e.propertyKey}`);
      if (e.crewMemberId) links.push(`crew:${e.crewMemberId.slice(0, 8)}`);
      const linkSuffix = links.length > 0 ? ` {${links.join(", ")}}` : "";
      return `- [${e.category} · ${provenance}] ${e.content}${linkSuffix}`;
    })
    .join("\n");

  const confirmNote = hasCustomerSourced
    ? "\n\nSome facts were reported by the customer. Confirm pricing or policy claims with the provider before acting on them."
    : "";

  return `## Context: ${customerName}\n\n${lines}${confirmNote}`;
}

/**
 * Build the standing instructions section from active business directives.
 * Scope-aware: all_customers always; specific_customer only when it matches
 * the active customer. Bounded and ordered by priority then recency.
 */
export async function buildDirectivesContext(
  tenantId: string,
  opts?: DirectivesContextOpts,
): Promise<string | null> {
  const customerActorId = opts?.customerActorId?.trim() || null;
  const customerName = opts?.customerName?.trim() || null;
  const specificValues = [customerActorId, customerName].filter(
    (v): v is string => Boolean(v),
  );

  const directives = await prisma.businessDirective.findMany({
    where: {
      tenantId,
      validUntil: null,
      OR: [
        { scope: "all_customers" },
        ...(specificValues.length > 0
          ? [
              {
                scope: "specific_customer" as const,
                scopeValue: { in: specificValues },
              },
            ]
          : []),
      ],
    },
    orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
    take: DIRECTIVES_TAKE,
    select: { content: true },
  });

  if (directives.length === 0) return null;

  const lines = directives.map((d) => `- ${d.content}`).join("\n");
  return (
    "## Standing instructions\n\n" +
    "These are rules set by the provider. Follow them unless the provider " +
    "explicitly overrides one in this conversation.\n\n" +
    lines
  );
}

/**
 * Build the multi-provider awareness section for homeowner prompts.
 * Returns null if the homeowner has relationships with 0 or 1 providers.
 */
export async function buildMultiProviderContext(
  customerActorId: string,
  activeProviderName: string,
): Promise<string | null> {
  const providerGroups = await prisma.customerMemoryEntry.groupBy({
    by: ["tenantId"],
    where: { customerActorId, validUntil: null },
  });

  if (providerGroups.length < 2) return null;

  const providers: Array<{ name: string; tenantId: string }> = [];
  for (const group of providerGroups) {
    const rows = await prisma.$queryRaw<Array<{ business_name: string | null }>>`
      SELECT business_name FROM public.provider_profiles WHERE id = ${group.tenantId}::uuid LIMIT 1
    `;
    const name = rows[0]?.business_name ?? "Unknown provider";
    providers.push({ name, tenantId: group.tenantId });
  }

  const providerList = providers
    .map((p) => `- ${p.name}`)
    .join("\n");

  return (
    "## Multi-provider awareness\n\n" +
    "This homeowner works with multiple providers through Village:\n" +
    providerList + "\n\n" +
    `You are currently representing ${activeProviderName}. If the homeowner's ` +
    "message seems to be about a different provider, ask which one they mean " +
    "before proceeding. Do not guess.\n\n" +
    "Name the business at the start of the conversation and when switching " +
    "context. Do not name the business in every message, that sounds robotic. " +
    "In the middle of an active conversation, just talk naturally."
  );
}
