import "server-only";

import { createHash, randomInt } from "node:crypto";

import { prisma } from "@/records/lib/prisma";
import { getSiteUrl } from "@/records/lib/site-url";
import { recordMetaConnectionEvent } from "@/records/lib/meta/connect/events";
import { revokeOpenConnectLinks } from "@/records/lib/meta/connect/links";
import { metaDrawerUrl, mirrorLeadAdsEvent } from "@/records/lib/meta/health/lead-ads-events";
import { redactReceiptsForConnections } from "@/records/lib/meta/retention";

/**
 * Meta's data deletion callback. The person who connected a Page
 * (owner or connector) removed Village in Facebook and asked for their data
 * to be deleted. Village deletes what it got from Facebook for them:
 * - the connection rows they made (the Page token, their Facebook user id,
 *   the name Facebook gave), which frees the Page;
 * - the form answers kept on those connections' lead receipts (ids, times
 *   and counts stay);
 * - their Facebook name on the owner's audit trail.
 * Leads already delivered stay with the business as its customer records
 * (the business decides about those; the status page says so).
 * The owner gets a Needs You item and one text that leads stopped; the
 * person who asked is not emailed.
 */

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function newConfirmationCode(length = 12): string {
  let code = "";
  for (let i = 0; i < length; i += 1) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

export const hashMetaUserId = (userId: string): string =>
  createHash("sha256").update(`meta-user:${userId}`, "utf8").digest("hex");

export function dataDeletionStatusUrl(code: string): string {
  return `${getSiteUrl().replace(/\/$/, "")}/meta-deletion/${encodeURIComponent(code)}`;
}

export async function findDataDeletionRequest(code: string) {
  if (!/^[A-Z0-9]{6,32}$/.test(code)) return null;
  return prisma.metaDataDeletionRequest.findUnique({
    where: { confirmationCode: code },
    select: {
      confirmationCode: true,
      status: true,
      connectionsRemoved: true,
      receiptsRedacted: true,
      requestedAt: true,
      completedAt: true,
    },
  });
}

export async function handleDataDeletion(
  metaUserId: string,
  deps: { mirror?: typeof mirrorLeadAdsEvent; now?: Date } = {},
): Promise<{ confirmationCode: string; url: string }> {
  const now = deps.now ?? new Date();
  const confirmationCode = newConfirmationCode();
  const request = await prisma.metaDataDeletionRequest.create({
    data: { confirmationCode, metaUserHash: hashMetaUserId(metaUserId), requestedAt: now },
    select: { id: true },
  });

  const connections = await prisma.metaPageConnection.findMany({
    where: { metaUserId },
    select: {
      id: true,
      providerProfileId: true,
      pageId: true,
      pageName: true,
      status: true,
      connectedByKind: true,
      connectedByName: true,
    },
  });
  const ids = connections.map((c) => c.id);

  const redacted = await redactReceiptsForConnections(ids);
  if (ids.length > 0) {
    // The audit trail keeps what happened and when, without their Facebook name.
    await prisma.metaConnectionEvent.updateMany({
      where: { connectionId: { in: ids } },
      data: { actorName: null },
    });
    await prisma.metaPageConnection.deleteMany({ where: { id: { in: ids } } });
  }

  for (const connection of connections) {
    // A link out for this business would only connect the same person again.
    await revokeOpenConnectLinks(connection.providerProfileId, now);
    await recordMetaConnectionEvent({
      providerProfileId: connection.providerProfileId,
      kind: "data_deleted",
      actorName: "Facebook",
      detail: {
        pageId: connection.pageId,
        pageName: connection.pageName,
        receiptsRedacted: redacted,
      },
    });
    if (connection.status === "active") {
      await (deps.mirror ?? mirrorLeadAdsEvent)(connection.providerProfileId, {
        kind: "stopped",
        idempotencyKey: `meta-stopped:${connection.id}:${now.toISOString()}`,
        pageName: connection.pageName,
        reason: "app_removed",
        connectorName: connection.connectedByKind === "link" ? connection.connectedByName : null,
        connectorEmailed: false,
        stoppedAt: now.toISOString(),
        drawerUrl: metaDrawerUrl(),
      });
    }
  }

  await prisma.metaDataDeletionRequest.update({
    where: { id: request.id },
    data: {
      status: "completed",
      connectionsRemoved: ids.length,
      receiptsRedacted: redacted,
      completedAt: new Date(),
    },
    select: { id: true },
  });

  return { confirmationCode, url: dataDeletionStatusUrl(confirmationCode) };
}
