import "server-only";

import { prisma } from "@/records/lib/prisma";
import { readMetaAppConfig, fetchLeadForms, type MetaAppConfig } from "@/records/lib/meta/connect/graph";
import { recordMetaConnectionEvent } from "@/records/lib/meta/connect/events";
import { buildExpiringLinkEmail, sendConnectLinkEmail } from "@/records/lib/meta/connect/email";
import {
  createConnectLink,
  findOpenConnectLink,
  revokeOpenConnectLinks,
} from "@/records/lib/meta/connect/links";
import { decryptMetaToken } from "@/records/lib/meta/token-crypto";
import { processMetaLead, type MetaLeadAdsConfig } from "@/records/lib/meta/process-lead-ad";
import {
  assessConnection,
  isDefinitiveGraphError,
  reasonFromGraphError,
  type AssessDeps,
  type MetaStopReason,
} from "@/records/lib/meta/health/assess";
import { listFormLeadsSince, type PulledLead } from "@/records/lib/meta/health/graph-health";
import { metaDrawerUrl, mirrorLeadAdsEvent } from "@/records/lib/meta/health/lead-ads-events";
import { markConnectionStopped, type StopDeps } from "@/records/lib/meta/health/stop";

/**
 * The daily check for one connection:
 * 1. debug_token, the Page, and the webhook subscription (re-subscribed
 *    silently when off). A dead token, a lost Page or a missing permission
 *    stops the connection and tells the owner and the connector once.
 * 2. A pull of each form's leads since the last good check (or, after a
 *    reconnect, since the last good check before the stop), delivered through
 *    the same path a webhook takes. leadgen_id idempotency and the receipts
 *    mean a lead is never created twice; test leads stay tests.
 * 3. Seven days before Meta's data access runs out, the connector gets a new
 *    link by email. The same email (worded for spend) goes 7 days before the
 *    stored ads user token runs out (about 60 days after sign-in), unless the
 *    leads warning already covers it: one reconnect renews both.
 */

/** Overlap with the last window, so a lead created mid-check is never skipped. */
const OVERLAP_MS = 2 * 60 * 60 * 1000;
/** Meta's lead reads are tied to the last 90 days; never ask for more. */
const MAX_LOOKBACK_MS = 90 * 24 * 60 * 60 * 1000;
const WARN_BEFORE_MS = 7 * 24 * 60 * 60 * 1000;
/** A run delivers at most this many missed leads; the next run picks up the rest. */
const MAX_DELIVER = 50;
/**
 * lastError prefix for a refusal Meta gave once without naming access for
 * certain (a plain 4xx). The next check stops the connection only if it sees
 * one again; any good or unanswered check in between clears it.
 */
const SUSPECT_PREFIX = "suspect: ";

export type CheckTrigger = "daily" | "reconnected" | "lead_failed";

export type CheckResult =
  | { status: "skipped"; reason: "not_found" | "not_active" | "token_unreadable" }
  | { status: "unknown"; detail: string }
  | { status: "stopped"; reason: string }
  | {
      status: "ok";
      pulled: number;
      recovered: number;
      resubscribed: boolean;
      warned: boolean;
    };

export type CheckDeps = AssessDeps &
  StopDeps & {
    app?: MetaAppConfig | null;
    fetchForms?: typeof fetchLeadForms;
    listLeads?: typeof listFormLeadsSince;
    process?: typeof processMetaLead;
    decrypt?: (ciphertext: string) => string;
  };

/** Where the pull starts: the last good check (minus overlap), never more than 90 days back. */
export function pullSince(args: {
  gapSince: Date | null;
  lastCheckedAt: Date | null;
  createdAt: Date;
  now: Date;
}): Date {
  const from = args.gapSince ?? args.lastCheckedAt ?? args.createdAt;
  const start = from.getTime() - OVERLAP_MS;
  return new Date(Math.max(start, args.now.getTime() - MAX_LOOKBACK_MS));
}

/** Whether the 7-day warning is due for this data access end. */
export function expiryWarningDue(args: {
  dataAccessExpiresAt: Date | null;
  expiryWarnedAt: Date | null;
  now: Date;
}): boolean {
  const ends = args.dataAccessExpiresAt?.getTime();
  if (!ends || ends <= args.now.getTime()) return false;
  if (ends - args.now.getTime() > WARN_BEFORE_MS) return false;
  return args.expiryWarnedAt === null;
}

export async function runConnectionCheck(
  connectionId: string,
  opts: { trigger: CheckTrigger; gapSince?: Date | null; now?: Date } = { trigger: "daily" },
  deps: CheckDeps = {},
): Promise<CheckResult> {
  const now = opts.now ?? deps.now ?? new Date();
  const connection = await prisma.metaPageConnection.findUnique({
    where: { id: connectionId },
    select: {
      id: true,
      providerProfileId: true,
      pageId: true,
      pageName: true,
      status: true,
      tokenCiphertext: true,
      textingMode: true,
      connectedByKind: true,
      connectedByName: true,
      alertEmail: true,
      lastCheckedAt: true,
      lastError: true,
      createdAt: true,
      dataAccessExpiresAt: true,
      expiryWarnedAt: true,
      adsTokenCiphertext: true,
      adsTokenExpiresAt: true,
      adsTokenWarnedAt: true,
    },
  });
  if (!connection) return { status: "skipped", reason: "not_found" };
  if (connection.status !== "active") return { status: "skipped", reason: "not_active" };

  let pageToken: string;
  try {
    pageToken = (deps.decrypt ?? decryptMetaToken)(connection.tokenCiphertext);
  } catch (err) {
    const reason = `token: ${err instanceof Error ? err.message : "decrypt failed"}`.slice(0, 200);
    await prisma.metaPageConnection.update({
      where: { id: connection.id },
      data: { lastError: reason },
      select: { id: true },
    });
    return { status: "skipped", reason: "token_unreadable" };
  }

  const app = deps.app === undefined ? readMetaAppConfig() : deps.app;
  const assessment = await assessConnection(
    { pageId: connection.pageId, pageToken, app, now },
    deps,
  );
  if (assessment.kind === "unknown") {
    await prisma.metaPageConnection.update({
      where: { id: connection.id },
      data: { lastError: assessment.detail.slice(0, 500) },
      select: { id: true },
    });
    return { status: "unknown", detail: assessment.detail };
  }
  const seenSuspect = connection.lastError?.startsWith(SUSPECT_PREFIX) ?? false;
  const stop = async (reason: MetaStopReason, detail: string): Promise<CheckResult> => {
    await markConnectionStopped(
      { connectionId: connection.id, reason, detail, actorName: "Village" },
      { ...deps, now },
    );
    return { status: "stopped", reason };
  };
  const noteSuspect = async (detail: string): Promise<CheckResult> => {
    await prisma.metaPageConnection.update({
      where: { id: connection.id },
      data: { lastError: `${SUSPECT_PREFIX}${detail}`.slice(0, 500) },
      select: { id: true },
    });
    return { status: "unknown", detail };
  };

  if (assessment.kind === "broken") return stop(assessment.reason, assessment.detail);
  if (assessment.kind === "suspect") {
    return seenSuspect
      ? stop(assessment.reason, assessment.detail)
      : noteSuspect(assessment.detail);
  }

  if (assessment.resubscribed) {
    await recordMetaConnectionEvent({
      providerProfileId: connection.providerProfileId,
      connectionId: connection.id,
      kind: "resubscribed",
      actorName: "Village",
    });
  }

  // The lead pull. Forms come from Meta (new ones included); a form the
  // connector switched off stays off.
  const since = pullSince({
    gapSince: opts.gapSince ?? null,
    lastCheckedAt: connection.lastCheckedAt,
    createdAt: connection.createdAt,
    now,
  });
  const routes = await prisma.metaFormRoute.findMany({
    where: { connectionId: connection.id },
    select: { formId: true, enabled: true },
  });
  const off = new Set(routes.filter((r) => !r.enabled).map((r) => r.formId));
  let formIds: string[];
  try {
    formIds = (await (deps.fetchForms ?? fetchLeadForms)(connection.pageId, pageToken)).map(
      (f) => f.id,
    );
  } catch {
    formIds = routes.map((r) => r.formId);
  }
  formIds = formIds.filter((id) => !off.has(id));

  const pulled: Array<PulledLead & { formId: string }> = [];
  // Any lead this run couldn't read or deliver keeps the window where it was,
  // so the next run asks for it again (leadgen_id idempotency stops doubles).
  let holdWindow = false;
  let suspect: string | null = null;
  for (const formId of formIds) {
    try {
      const leads = await (deps.listLeads ?? listFormLeadsSince)(formId, pageToken, since);
      pulled.push(...leads.map((l) => ({ ...l, formId })));
    } catch (err) {
      holdWindow = true;
      const reason = reasonFromGraphError(err);
      if (reason) {
        // The token and Page are fine (checked above), so a refused lead read
        // is Leads Access Manager; a 190 here still means signed out. Meta
        // documents no code for Leads Access Manager, so a plain 4xx stops
        // only when the previous check saw one too.
        const stopReason = reason === "page_access_lost" ? "leads_access_blocked" : reason;
        const detail = `leads read refused on form ${formId} (${err instanceof Error ? err.message : "error"})`;
        if (isDefinitiveGraphError(err) || seenSuspect) return stop(stopReason, detail);
        suspect = suspect ?? detail;
      }
      // Otherwise Meta didn't answer for this form; the held window covers it.
    }
  }

  const settled = pulled.length
    ? await prisma.metaLeadReceipt.findMany({
        where: {
          leadgenId: { in: pulled.map((l) => l.id) },
          OR: [
            { providerLeadId: { not: null } },
            { legacyLeadId: { not: null } },
            { isTest: true },
          ],
        },
        select: { leadgenId: true },
      })
    : [];
  const done = new Set(settled.map((r) => r.leadgenId));
  const unsettled = pulled.filter((l) => !done.has(l.id));
  // More than one run's worth: the rest come next run, from the same window.
  if (unsettled.length > MAX_DELIVER) holdWindow = true;
  const missed = unsettled.slice(0, MAX_DELIVER);

  const config: MetaLeadAdsConfig = {
    pageAccessToken: pageToken,
    providerProfileId: connection.providerProfileId,
    connectionId: connection.id,
    textingMode: connection.textingMode,
  };
  const recoveredAt: Date[] = [];
  for (const lead of missed) {
    const outcome = await (deps.process ?? processMetaLead)(
      { leadgenId: lead.id, pageId: connection.pageId, formId: lead.formId, adId: null },
      config,
      { receivedVia: "sweep" },
    );
    if (outcome.status === "delivered" || outcome.status === "no_phone") {
      recoveredAt.push(lead.createdTime ?? now);
    } else if (outcome.status === "retry_later") {
      holdWindow = true;
    }
  }

  if (recoveredAt.length > 0) {
    const times = recoveredAt.map((d) => d.getTime());
    await recordMetaConnectionEvent({
      providerProfileId: connection.providerProfileId,
      connectionId: connection.id,
      kind: "leads_recovered",
      actorName: "Village",
      detail: {
        count: recoveredAt.length,
        from: new Date(Math.min(...times)).toISOString(),
        to: new Date(Math.max(...times)).toISOString(),
        trigger: opts.trigger,
      },
    });
  }

  // A data access end that moved out (the connector signed in again) re-arms the warning.
  const expiresAt = assessment.dataAccessExpiresAt;
  const rearm =
    connection.expiryWarnedAt !== null &&
    expiresAt !== null &&
    (connection.dataAccessExpiresAt === null ||
      expiresAt.getTime() > connection.dataAccessExpiresAt.getTime() + 24 * 60 * 60 * 1000);
  const warnedAt = rearm ? null : connection.expiryWarnedAt;
  let warned = false;
  if (expiryWarningDue({ dataAccessExpiresAt: expiresAt, expiryWarnedAt: warnedAt, now })) {
    warned = await sendExpiryWarning(connection, expiresAt!, "leads", { ...deps, now });
  }

  // The ads token (spend only) has its own end. One reconnect renews both, so
  // a leads warning sent this run, or one already out for an end that comes
  // first, covers it: never two links at once.
  const adsEnds = connection.adsTokenCiphertext ? connection.adsTokenExpiresAt : null;
  let adsWarnedAt = connection.adsTokenWarnedAt;
  if (expiryWarningDue({ dataAccessExpiresAt: adsEnds, expiryWarnedAt: adsWarnedAt, now })) {
    const leadsLinkCovers =
      warned ||
      (warnedAt !== null && expiresAt !== null && expiresAt.getTime() <= adsEnds!.getTime());
    if (leadsLinkCovers) adsWarnedAt = now;
    else if (await sendExpiryWarning(connection, adsEnds!, "ad_spend", { ...deps, now })) {
      adsWarnedAt = now;
    }
  }

  await prisma.metaPageConnection.update({
    where: { id: connection.id },
    data: {
      dataAccessExpiresAt: expiresAt,
      ...(assessment.scopes ? { scopes: assessment.scopes } : {}),
      ...(holdWindow ? {} : { lastCheckedAt: now }),
      lastError: suspect ? `${SUSPECT_PREFIX}${suspect}`.slice(0, 500) : assessment.subscribeError,
      expiryWarnedAt: warned ? now : warnedAt,
      adsTokenWarnedAt: adsWarnedAt,
    },
    select: { id: true },
  });

  return {
    status: "ok",
    pulled: pulled.length,
    recovered: recoveredAt.length,
    resubscribed: assessment.resubscribed,
    warned,
  };
}

/**
 * The 7-day warning: a new one-time link by email to the connector (the
 * owner's own email when the owner connected). Never a text. The owner hears
 * only if it lapses (Needs You then).
 */
async function sendExpiryWarning(
  connection: {
    id: string;
    providerProfileId: string;
    pageName: string;
    connectedByKind: "owner" | "link";
    connectedByName: string | null;
    alertEmail: string | null;
  },
  endsAt: Date,
  what: "leads" | "ad_spend",
  deps: StopDeps & { now: Date },
): Promise<boolean> {
  const owner = await prisma.providerProfile.findUnique({
    where: { id: connection.providerProfileId },
    select: {
      userId: true,
      businessName: true,
      timezone: true,
      user: { select: { email: true, firstName: true } },
    },
  });
  if (!owner) return false;
  const viaLink = connection.connectedByKind === "link";
  const to = viaLink ? connection.alertEmail : (owner.user?.email ?? null);
  if (!to) return false;
  const businessName = owner.businessName?.trim() || connection.pageName;
  // An owner who connected can reconnect from the drawer; a link works for them too.
  const name = viaLink ? connection.connectedByName : (owner.user?.firstName ?? null);
  try {
    const link = await createConnectLink({
      providerProfileId: connection.providerProfileId,
      createdByUserId: owner.userId,
      purpose: "reconnect",
      sentToName: name,
      sentToEmail: to,
      now: deps.now,
    });
    try {
      await (deps.sendEmail ?? sendConnectLinkEmail)({
        to,
        replyTo: viaLink ? (owner.user?.email ?? null) : null,
        businessName,
        email: buildExpiringLinkEmail({
          recipientName: name,
          businessName,
          endsAt,
          url: link.url,
          expiresAt: link.expiresAt,
          timeZone: owner.timezone,
          what,
        }),
      });
    } catch (err) {
      console.error("[meta-health] expiry email failed", { err: String(err).slice(0, 200) });
      await revokeOpenConnectLinks(connection.providerProfileId, deps.now);
      return false;
    }
    await recordMetaConnectionEvent({
      providerProfileId: connection.providerProfileId,
      connectionId: connection.id,
      kind: "expiry_warned",
      actorName: "Village",
      detail: { linkId: link.id, sentToEmail: to, endsAt: endsAt.toISOString(), for: what },
    });
    return true;
  } catch (err) {
    console.error("[meta-health] expiry link not made", { err: String(err).slice(0, 200) });
    return false;
  }
}

/**
 * A stopped connection whose owner item may not have reached comms (comms
 * down at the moment it stopped): the daily run sends the same event again.
 * Comms keys it by the stop, so the owner never gets a second item or text.
 */
export async function resendStopAlert(
  connectionId: string,
  deps: Pick<StopDeps, "mirror"> = {},
): Promise<boolean> {
  const connection = await prisma.metaPageConnection.findUnique({
    where: { id: connectionId },
    select: {
      id: true,
      providerProfileId: true,
      pageName: true,
      status: true,
      statusReason: true,
      stoppedAt: true,
      connectedByKind: true,
      connectedByName: true,
      alertEmail: true,
    },
  });
  if (!connection || connection.status !== "needs_reconnect" || !connection.stoppedAt) return false;
  const reason = connection.statusReason ?? "signed_out";
  const open = await findOpenConnectLink(connection.providerProfileId);
  return (deps.mirror ?? mirrorLeadAdsEvent)(connection.providerProfileId, {
    kind: "stopped",
    idempotencyKey: `meta-stopped:${connection.id}:${connection.stoppedAt.toISOString()}`,
    pageName: connection.pageName,
    reason: reason as Parameters<typeof markConnectionStopped>[0]["reason"],
    connectorName: connection.connectedByKind === "link" ? connection.connectedByName : null,
    connectorEmailed: Boolean(open?.sentToEmail && open.sentToEmail === connection.alertEmail),
    stoppedAt: connection.stoppedAt.toISOString(),
    drawerUrl: metaDrawerUrl(),
  });
}
