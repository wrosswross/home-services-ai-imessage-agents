import { prisma } from "@/lib/prisma";

export type OutboundEmailStats = {
  sent: number;
  bounced: number;
  complained: number;
  unsubscribed: number;
};

export async function getOutboundEmailStats(
  tenantId: string,
  windowStart: Date,
  windowEnd: Date,
): Promise<OutboundEmailStats> {
  const [sentResult, suppressionResult] = await Promise.all([
    prisma.transportLedger.count({
      where: {
        tenantId,
        channel: "email",
        direction: "outbound",
        createdAt: { gte: windowStart, lte: windowEnd },
      },
    }),
    // Suppressions are not windowed; they represent the current state of blocked addresses
    prisma.suppression.groupBy({
      by: ["reason"],
      where: { tenantId, channel: "email" },
      _count: true,
    }),
  ]);

  const byReason: Record<string, number> = {};
  for (const row of suppressionResult) {
    byReason[row.reason] = row._count;
  }

  return {
    sent: sentResult,
    bounced: byReason["bounced"] ?? 0,
    complained: byReason["complained"] ?? 0,
    unsubscribed: byReason["unsubscribed"] ?? 0,
  };
}
