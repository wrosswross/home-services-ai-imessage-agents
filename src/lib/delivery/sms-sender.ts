// Resolve which Village phone number to send SMS from for a tenant.
//
// Tenants with a dedicated Blooio number get their own endpoint. Everyone else
// sends through the shared switchboard endpoint (is_shared = true, owned by the
// Village house tenant). Falls back to BLOOIO_DEFAULT_NUMBER so sends keep
// working even before the shared endpoint row exists.

import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";

export async function getSmsSenderAddress(
  tenantId: string,
): Promise<string | null> {
  const dedicated = await prisma.channelEndpoint.findFirst({
    where: { tenantId, channel: "sms", active: true, isShared: false },
    select: { address: true },
  });
  if (dedicated) return dedicated.address;

  const shared = await prisma.channelEndpoint.findFirst({
    where: { channel: "sms", active: true, isShared: true },
    select: { address: true },
  });
  return shared?.address ?? env.BLOOIO_DEFAULT_NUMBER ?? null;
}
