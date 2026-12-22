import "server-only";

import { prisma } from "@/records/lib/prisma";
import { recordMetaConnectionEvent } from "@/records/lib/meta/connect/events";
import { buildStoppedLinkEmail, sendConnectLinkEmail } from "@/records/lib/meta/connect/email";
import { createConnectLink, revokeOpenConnectLinks } from "@/records/lib/meta/connect/links";
import type { MetaStopReason } from "@/records/lib/meta/health/assess";
import { metaDrawerUrl, mirrorLeadAdsEvent } from "@/records/lib/meta/health/lead-ads-events";

export type StopDeps = {
  sendEmail?: typeof sendConnectLinkEmail;
  mirror?: typeof mirrorLeadAdsEvent;
  now?: Date;
};

/**
 * Marks a connection stopped and tells people, once per stop:
 * - the owner: one Needs You item and one text, through comms;
 * - the connector: an email with a new one-time link, never a text (the
 *   Village number is shared with homeowners). No link goes to a connector
 *   who lost their role on the Page; the owner sends one to someone else.
 * A connection already stopped is left as it is: the first stop told everyone.
 * Returns false when it was already stopped (or gone).
 */
export async function markConnectionStopped(
  args: {
    connectionId: string;
    reason: MetaStopReason;
    detail: string;
    /** "Village" for the daily check, "Facebook" for Meta's callbacks. */
    actorName: string;
    eventKind?: "broken" | "deauthorized";
  },
  deps: StopDeps = {},
): Promise<boolean> {
  const now = deps.now ?? new Date();
  const updated = await prisma.metaPageConnection.updateMany({
    where: { id: args.connectionId, status: "active" },
    data: {
      status: "needs_reconnect",
      statusReason: args.reason,
      stoppedAt: now,
      lastError: args.detail.slice(0, 500),
      // The person's user token is dropped on any stop,
      // a deauthorize above all: a stopped connection reads no spend, and
      // reconnecting stores a fresh one.
      adsTokenCiphertext: null,
    },
  });
  if (updated.count === 0) return false;

  const connection = await prisma.metaPageConnection.findUnique({
    where: { id: args.connectionId },
    select: {
      id: true,
      providerProfileId: true,
      pageId: true,
      pageName: true,
      connectedByKind: true,
      connectedByName: true,
      alertEmail: true,
      providerProfile: {
        select: {
          userId: true,
          businessName: true,
          timezone: true,
          user: { select: { email: true } },
        },
      },
    },
  });
  if (!connection) return false;

  await recordMetaConnectionEvent({
    providerProfileId: connection.providerProfileId,
    connectionId: connection.id,
    kind: args.eventKind ?? "broken",
    actorName: args.actorName,
    detail: { reason: args.reason, pageId: connection.pageId },
  });

  const owner = connection.providerProfile;
  const businessName = owner.businessName?.trim() || connection.pageName;
  const emailConnector =
    connection.connectedByKind === "link" &&
    Boolean(connection.alertEmail) &&
    args.reason !== "page_access_lost";

  let connectorEmailed = false;
  if (emailConnector && connection.alertEmail) {
    try {
      const link = await createConnectLink({
        providerProfileId: connection.providerProfileId,
        createdByUserId: owner.userId,
        purpose: "reconnect",
        sentToName: connection.connectedByName,
        sentToEmail: connection.alertEmail,
        now,
      });
      try {
        await (deps.sendEmail ?? sendConnectLinkEmail)({
          to: connection.alertEmail,
          replyTo: owner.user?.email ?? null,
          businessName,
          email: buildStoppedLinkEmail({
            recipientName: connection.connectedByName,
            businessName,
            reason: args.reason as Exclude<MetaStopReason, "page_access_lost">,
            url: link.url,
            expiresAt: link.expiresAt,
            timeZone: owner.timezone,
          }),
        });
        connectorEmailed = true;
        await recordMetaConnectionEvent({
          providerProfileId: connection.providerProfileId,
          connectionId: connection.id,
          kind: "link_sent",
          actorName: "Village",
          detail: {
            linkId: link.id,
            delivery: "email",
            sentToName: connection.connectedByName,
            sentToEmail: connection.alertEmail,
            why: "stopped",
          },
        });
      } catch (err) {
        console.error("[meta-health] connector email failed", { err: String(err).slice(0, 200) });
        // A link nobody received shouldn't sit as "waiting".
        await revokeOpenConnectLinks(connection.providerProfileId, now);
      }
    } catch (err) {
      console.error("[meta-health] reconnect link not made", { err: String(err).slice(0, 200) });
    }
  }

  await (deps.mirror ?? mirrorLeadAdsEvent)(connection.providerProfileId, {
    kind: "stopped",
    idempotencyKey: `meta-stopped:${connection.id}:${now.toISOString()}`,
    pageName: connection.pageName,
    reason: args.reason,
    connectorName: connection.connectedByKind === "link" ? connection.connectedByName : null,
    connectorEmailed,
    stoppedAt: now.toISOString(),
    drawerUrl: metaDrawerUrl(),
  });
  return true;
}
