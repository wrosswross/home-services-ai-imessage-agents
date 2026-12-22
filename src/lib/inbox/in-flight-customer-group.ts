// The most recently inbound active customer_group for a tenant, used to stop
// provider_dm fast-paths from firing against a different customer.

import { resolveTenantCustomerName } from "@/lib/identity/customer-name";
import { prisma } from "@/lib/prisma";

export const DEFAULT_IN_FLIGHT_WINDOW_MS = 15 * 60 * 1000;

export type InFlightCustomerGroup = {
  conversationId: string;
  customerActorId: string;
  customerFirstName: string | null;
  customerDisplayName: string;
  lastInboundAt: Date;
};

export async function findInFlightCustomerGroup(
  tenantId: string,
  opts?: { withinMs?: number; now?: Date },
): Promise<InFlightCustomerGroup | null> {
  const withinMs = opts?.withinMs ?? DEFAULT_IN_FLIGHT_WINDOW_MS;
  const now = opts?.now ?? new Date();
  const cutoff = new Date(now.getTime() - withinMs);

  const rows = await prisma.conversation.findMany({
    where: {
      tenantId,
      mode: "customer_group",
      active: true,
    },
    orderBy: { lastInboundAt: "desc" },
    take: 20,
    select: {
      id: true,
      lastInboundAt: true,
      participants: {
        where: { role: "homeowner", removedAt: null },
        take: 1,
        select: {
          actorId: true,
          actor: {
            select: { firstName: true, lastName: true },
          },
        },
      },
    },
  });

  const eligible = rows
    .filter((row) => {
      if (!row.lastInboundAt) return false;
      if (row.lastInboundAt.getTime() < cutoff.getTime()) return false;
      return Boolean(row.participants[0]?.actorId);
    })
    .sort(
      (a, b) =>
        (b.lastInboundAt?.getTime() ?? 0) - (a.lastInboundAt?.getTime() ?? 0),
    );

  const row = eligible[0];
  const participant = row?.participants[0];
  if (!row?.lastInboundAt || !participant) return null;

  const actorName = [participant.actor?.firstName, participant.actor?.lastName]
    .filter(Boolean)
    .join(" ")
    .trim();
  let customerDisplayName = actorName;
  let customerFirstName = participant.actor?.firstName?.trim() || null;
  if (!customerDisplayName) {
    customerDisplayName =
      (await resolveTenantCustomerName({
        tenantId,
        actorId: participant.actorId,
      })) || "the customer";
  }
  if (!customerFirstName && customerDisplayName !== "the customer") {
    customerFirstName = customerDisplayName.split(/\s+/)[0] ?? null;
  }

  return {
    conversationId: row.id,
    customerActorId: participant.actorId,
    customerFirstName,
    customerDisplayName: customerDisplayName || "the customer",
    lastInboundAt: row.lastInboundAt,
  };
}
