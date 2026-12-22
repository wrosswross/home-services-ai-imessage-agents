import "server-only";

import { prisma } from "@/records/lib/prisma";
import { monthToDateWindows, providerZone } from "@/records/lib/analytics/revenue";
import { findOpenConnectLink } from "@/records/lib/meta/connect/links";
import { META_STOP_REASONS, type MetaStopReason } from "@/records/lib/meta/health/assess";
import { isMetaResultsOnForProvider } from "@/records/lib/meta/results/flag";

/**
 * What the owner's Meta lead ads drawer shows: not connected,
 * waiting (a link is out), connected (by you, or by someone else), or stopped.
 * Dates go out as ISO strings; the drawer formats them.
 */

export type MetaDrawerState = "not_connected" | "waiting" | "connected" | "stopped";

export type MetaOwnerView = {
  state: MetaDrawerState;
  connection: {
    pageName: string;
    instagramUsername: string | null;
    connectedByYou: boolean;
    connectedByName: string | null;
    /** Where a new link goes by default when it stops. */
    connectorEmail: string | null;
    connectedAt: string;
    stoppedAt: string | null;
    /** Why it stopped, for the drawer's reason line. */
    stoppedReason: MetaStopReason | null;
    textingMode: "all" | "checkbox";
  } | null;
  /** Leads the daily check or a reconnect pulled in during the last 7 days ("2 leads from Dec 14 to 16 are in Leads"). */
  recovered: { count: number; from: string; to: string } | null;
  link: {
    sentToName: string | null;
    sentToEmail: string | null;
    sentAt: string;
    expiresAt: string;
  } | null;
  leadsThisMonth: number;
  bookedThisMonth: number;
  forms: Array<{ formId: string; formName: string; enabled: boolean }>;
  /**
   * "Send results to Meta". Null while META_CAPI_ENABLED is off or
   * not connected: the switch doesn't render. `lookup` is how finding the
   * dataset went (null: not looked yet); `datasetName` when one is set.
   */
  results: {
    on: boolean;
    lookup: "found" | "picked" | "pick" | "none" | "no_ad_account" | null;
    datasetName: string | null;
    hasDataset: boolean;
  } | null;
};

const RECOVERED_SHOWN_MS = 7 * 24 * 60 * 60 * 1000;

function readRecovered(detail: unknown): MetaOwnerView["recovered"] {
  const d = (detail ?? {}) as { count?: unknown; from?: unknown; to?: unknown };
  if (typeof d.count !== "number" || d.count < 1) return null;
  if (typeof d.from !== "string" || typeof d.to !== "string") return null;
  return { count: d.count, from: d.from, to: d.to };
}

export async function getMetaOwnerView(
  providerProfileId: string,
  now: Date = new Date(),
): Promise<MetaOwnerView> {
  const [profile, connection, link] = await Promise.all([
    prisma.providerProfile.findUnique({
      where: { id: providerProfileId },
      select: { timezone: true },
    }),
    prisma.metaPageConnection.findUnique({
      where: { providerProfileId },
      select: {
        id: true,
        pageName: true,
        instagramUsername: true,
        connectedByKind: true,
        connectedByName: true,
        alertEmail: true,
        status: true,
        textingMode: true,
        createdAt: true,
        updatedAt: true,
        lastCheckedAt: true,
        stoppedAt: true,
        statusReason: true,
        sendResults: true,
        datasetId: true,
        datasetName: true,
        datasetLookup: true,
      },
    }),
    findOpenConnectLink(providerProfileId, now),
  ]);

  const linkView = link
    ? {
        sentToName: link.sentToName,
        sentToEmail: link.sentToEmail,
        sentAt: link.createdAt.toISOString(),
        expiresAt: link.expiresAt.toISOString(),
      }
    : null;

  if (!connection || connection.status === "disconnected") {
    return {
      state: linkView ? "waiting" : "not_connected",
      connection: null,
      link: linkView,
      leadsThisMonth: 0,
      bookedThisMonth: 0,
      forms: [],
      recovered: null,
      results: null,
    };
  }

  const monthStart = monthToDateWindows(now, providerZone(profile?.timezone)).current.start;
  const [receipts, forms, recoveredEvent] = await Promise.all([
    prisma.metaLeadReceipt.findMany({
      where: { connectionId: connection.id, isTest: false, receivedAt: { gte: monthStart } },
      select: { providerLeadId: true },
      take: 1000,
    }),
    prisma.metaFormRoute.findMany({
      where: { connectionId: connection.id },
      orderBy: { createdAt: "asc" },
      select: { formId: true, formName: true, enabled: true },
    }),
    prisma.metaConnectionEvent.findFirst({
      where: {
        connectionId: connection.id,
        kind: "leads_recovered",
        createdAt: { gte: new Date(now.getTime() - RECOVERED_SHOWN_MS) },
      },
      orderBy: { createdAt: "desc" },
      select: { detail: true },
    }),
  ]);
  const leadIds = receipts.map((r) => r.providerLeadId).filter((id): id is string => Boolean(id));
  const booked =
    leadIds.length > 0
      ? await prisma.providerLead.count({
          where: { id: { in: leadIds }, providerProfileId, bookedAt: { not: null } },
        })
      : 0;

  const stopped = connection.status === "needs_reconnect";
  return {
    state: stopped ? "stopped" : "connected",
    connection: {
      pageName: connection.pageName,
      instagramUsername: connection.instagramUsername,
      connectedByYou: connection.connectedByKind === "owner",
      connectedByName: connection.connectedByName,
      connectorEmail: connection.alertEmail,
      connectedAt: connection.createdAt.toISOString(),
      // A row stopped before the stoppedAt column existed falls back to its last change.
      stoppedAt: stopped ? (connection.stoppedAt ?? connection.updatedAt).toISOString() : null,
      stoppedReason:
        stopped && (META_STOP_REASONS as readonly string[]).includes(connection.statusReason ?? "")
          ? (connection.statusReason as MetaStopReason)
          : null,
      textingMode: connection.textingMode,
    },
    link: linkView,
    leadsThisMonth: receipts.length,
    bookedThisMonth: booked,
    forms,
    recovered: stopped ? null : readRecovered(recoveredEvent?.detail),
    results: isMetaResultsOnForProvider(providerProfileId)
      ? {
          on: connection.sendResults,
          lookup: connection.datasetLookup,
          datasetName: connection.datasetName,
          hasDataset: Boolean(connection.datasetId),
        }
      : null,
  };
}
