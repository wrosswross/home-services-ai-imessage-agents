import "server-only";

import { Prisma } from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";
import { encryptMetaToken } from "@/records/lib/meta/token-crypto";
import { buildConnectCheck, type ConnectCheck } from "@/records/lib/meta/connect/check";
import { recordMetaConnectionEvent } from "@/records/lib/meta/connect/events";
import { syncFormRoutes, type FormRouteView } from "@/records/lib/meta/connect/form-routes";
import {
  checkFormLeadsAccess,
  fetchAdAccounts,
  fetchGrantedScopes,
  fetchLeadForms,
  fetchManagedPages,
  subscribePageToLeadgen,
  type LeadsAccess,
  type MetaLeadForm,
  type MetaManagedPage,
} from "@/records/lib/meta/connect/graph";
import { linkState } from "@/records/lib/meta/connect/links";
import { mirrorLeadAdsEvent } from "@/records/lib/meta/health/lead-ads-events";
import { queueSpendFetchAfterConnect } from "@/records/lib/meta/ads/spend-event";
import type { MetaConnectSession } from "@/records/lib/meta/connect/session";

/**
 * Picking the Page: list the Pages the person can use, then
 * check and connect the one they pick. The connection is made only when
 * nothing blocking is missing; the link is used up at that moment, not when
 * opened. A Page is on at most one Village business (unique pageId).
 */

export type PageChoice = {
  id: string;
  name: string;
  instagramUsername: string | null;
  /** Already sends leads to another Village business: shown, can't be picked. */
  takenByOther: boolean;
};

export async function listPageChoices(
  session: MetaConnectSession,
  deps: { fetchPages?: typeof fetchManagedPages } = {},
): Promise<PageChoice[]> {
  if (!session.userToken) return [];
  const pages = await (deps.fetchPages ?? fetchManagedPages)(session.userToken);
  if (pages.length === 0) return [];
  const taken = await prisma.metaPageConnection.findMany({
    where: { pageId: { in: pages.map((p) => p.id) } },
    select: { pageId: true, providerProfileId: true },
  });
  const otherBusiness = new Set(
    taken
      .filter((row) => row.providerProfileId !== session.providerProfileId)
      .map((row) => row.pageId),
  );
  return pages.map((page) => ({
    id: page.id,
    name: page.name,
    instagramUsername: page.instagramUsername,
    takenByOther: otherBusiness.has(page.id),
  }));
}

/** The session's ISO token end as a Date; null when missing or unreadable. */
const tokenEnd = (iso: string | null | undefined): Date | null => {
  if (!iso) return null;
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : at;
};

export type ConnectOutcome =
  | { kind: "connected"; connectionId: string; check: ConnectCheck; forms: FormRouteView[] }
  | { kind: "missing"; check: ConnectCheck }
  | { kind: "page_not_found" }
  | { kind: "taken" }
  | { kind: "link_closed" }
  | { kind: "signed_out" };

type ConnectDeps = {
  fetchPages?: typeof fetchManagedPages;
  fetchScopes?: typeof fetchGrantedScopes;
  subscribe?: typeof subscribePageToLeadgen;
  fetchForms?: (pageId: string, pageToken: string) => Promise<MetaLeadForm[]>;
  leadsAccess?: typeof checkFormLeadsAccess;
  fetchAds?: typeof fetchAdAccounts;
  syncForms?: typeof syncFormRoutes;
  /** Queues the health check that pulls in the leads from the gap. */
  queueGapPull?: (args: { connectionId: string; gapSince: Date }) => Promise<void>;
  /** Queues the first ad spend fetch. */
  queueSpendFetch?: (connectionId: string) => Promise<void>;
};

/** Sends the check event; a failed send leaves the gap to the next daily check. */
async function queueGapPullDefault(args: { connectionId: string; gapSince: Date }): Promise<void> {
  const { inngest } = await import("@/records/inngest/client");
  await inngest.send({
    name: "village/meta-connection.check",
    id: `meta-check:${args.connectionId}:reconnected:${args.gapSince.toISOString()}`,
    data: {
      connectionId: args.connectionId,
      trigger: "reconnected",
      gapSince: args.gapSince.toISOString(),
    },
  });
}

class LinkClosedError extends Error {}

async function safe<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

/** Runs the check on the picked Page and, when nothing blocking is missing, connects it. */
export async function connectPickedPage(
  session: MetaConnectSession,
  pageId: string,
  deps: ConnectDeps = {},
): Promise<ConnectOutcome> {
  if (!session.userToken) return { kind: "signed_out" };

  let link: { id: string; sentToName: string | null; sentToEmail: string | null } | null = null;
  let reentry = false;
  if (session.mode === "link") {
    if (!session.linkId) return { kind: "link_closed" };
    const row = await prisma.metaConnectLink.findUnique({
      where: { id: session.linkId },
      select: {
        id: true,
        providerProfileId: true,
        sentToName: true,
        sentToEmail: true,
        expiresAt: true,
        usedAt: true,
        revokedAt: true,
        connectionId: true,
      },
    });
    if (!row || row.providerProfileId !== session.providerProfileId) return { kind: "link_closed" };
    // The same person checking again after connecting is fine; anyone else needs a new link.
    reentry =
      row.usedAt !== null && row.connectionId !== null && row.connectionId === session.connectionId;
    if (!reentry && linkState(row) !== "open") return { kind: "link_closed" };
    link = row;
  }

  const pages = await safe(
    () => (deps.fetchPages ?? fetchManagedPages)(session.userToken!),
    [] as MetaManagedPage[],
  );
  const page = pages.find((p) => p.id === pageId);
  if (!page || !page.accessToken) return { kind: "page_not_found" };

  const existing = await prisma.metaPageConnection.findUnique({
    where: { pageId },
    select: { providerProfileId: true },
  });
  if (existing && existing.providerProfileId !== session.providerProfileId)
    return { kind: "taken" };

  const pageToken = page.accessToken;
  const [scopes, subscribed, forms, adAccounts] = await Promise.all([
    safe(() => (deps.fetchScopes ?? fetchGrantedScopes)(session.userToken!), [] as string[]),
    safe(() => (deps.subscribe ?? subscribePageToLeadgen)(pageId, pageToken), false),
    safe(
      () => (deps.fetchForms ?? fetchLeadForms)(pageId, pageToken),
      null as MetaLeadForm[] | null,
    ),
    safe(
      () => (deps.fetchAds ?? fetchAdAccounts)(session.userToken!),
      [] as Array<{ id: string; name: string | null }>,
    ),
  ]);

  // Leads access is read on one active form. A Page with no forms yet has
  // nothing to read, so it stays unconfirmed ("Can't confirm yet"), never granted.
  let leadsAccess: LeadsAccess = "unknown";
  const probe = forms ? (forms.find((f) => f.status === "ACTIVE") ?? forms[0]) : undefined;
  if (probe) leadsAccess = await (deps.leadsAccess ?? checkFormLeadsAccess)(probe.id, pageToken);

  const check = buildConnectCheck({
    pageTasks: page.tasks,
    grantedScopes: scopes,
    subscribed,
    leadsAccess,
    hasForms: forms ? forms.length > 0 : undefined,
    adAccounts,
  });

  const actorName =
    session.mode === "link" ? (link?.sentToName ?? session.metaName) : session.metaName;
  if (check.blocked) {
    await recordMetaConnectionEvent({
      providerProfileId: session.providerProfileId,
      kind: "check_failed",
      actorName,
      detail: {
        pageId,
        missing: check.items.filter((i) => i.blocking && !i.ok).map((i) => i.key),
        leadsAccess,
      },
    });
    return { kind: "missing", check };
  }

  const canReadSpend = adAccounts.length > 0 && scopes.includes("ads_read");
  const prior = await prisma.metaPageConnection.findUnique({
    where: { providerProfileId: session.providerProfileId },
    select: { id: true, pageId: true, status: true, lastCheckedAt: true, stoppedAt: true },
  });
  // Reconnecting a stopped Page: the leads since its last good check were
  // missed (the webhook ignores a stopped Page). Keep that check time, so the
  // daily check covers the gap even if the queued pull below is lost.
  const gapSince =
    prior && prior.pageId === pageId && prior.status === "needs_reconnect"
      ? (prior.lastCheckedAt ?? prior.stoppedAt)
      : null;
  const data = {
    pageId,
    pageName: page.name,
    instagramUsername: page.instagramUsername,
    tokenCiphertext: encryptMetaToken(pageToken),
    tokenKind: "user_page" as const,
    metaUserId: session.metaUserId,
    connectedByKind: session.mode === "link" ? ("link" as const) : ("owner" as const),
    connectedByName: session.mode === "link" ? (link?.sentToName ?? session.metaName) : null,
    alertEmail: session.mode === "link" ? (link?.sentToEmail ?? null) : null,
    linkId: link?.id ?? null,
    scopes,
    // Cost per lead needs to know which account paid; only a single shared account is certain.
    adAccountId: adAccounts.length === 1 ? adAccounts[0]!.id : null,
    // Ads Insights reads ad accounts, which the Page token can't: keep the
    // person's long-lived user token (encrypted) only when it can read spend.
    adsTokenCiphertext: canReadSpend ? encryptMetaToken(session.userToken!) : null,
    // Its own end (about 60 days), so the daily check can warn the connector 7 days ahead.
    adsTokenExpiresAt: canReadSpend ? tokenEnd(session.userTokenExpiresAt) : null,
    adsTokenWarnedAt: null,
    spendBlocked: canReadSpend ? null : ("no_ad_account" as const),
    status: "active" as const,
    statusReason: null,
    lastError: null,
    lastCheckedAt: gapSince ?? new Date(),
    stoppedAt: null,
    expiryWarnedAt: null,
  };

  let connectionId: string;
  try {
    const row = await prisma.$transaction(async (tx) => {
      const pageChanged = Boolean(prior && prior.pageId !== pageId);
      if (prior && pageChanged) {
        // A different Page replaces the old one: its forms go with it, and so
        // does its ad spend, which would otherwise count against
        // the new Page's leads.
        await tx.metaFormRoute.deleteMany({ where: { connectionId: prior.id } });
        await tx.metaCampaignSpend.deleteMany({ where: { connectionId: prior.id } });
      }
      const saved = await tx.metaPageConnection.upsert({
        where: { providerProfileId: session.providerProfileId },
        create: { providerProfileId: session.providerProfileId, ...data },
        // A new Page starts its spend from today (Analytics counts spend from
        // the connect day, createdAt) and backfills afresh.
        update: pageChanged ? { ...data, createdAt: new Date(), spendFetchedAt: null } : data,
        select: { id: true },
      });
      if (link) {
        // Used up only if still open at this moment: two people on the same
        // link at once can't both connect (the loser's upsert rolls back).
        const used = await tx.metaConnectLink.updateMany({
          where: reentry
            ? { id: link.id, connectionId: session.connectionId }
            : { id: link.id, usedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
          data: { usedAt: new Date(), connectionId: saved.id },
        });
        if (used.count === 0) throw new LinkClosedError();
      }
      return saved;
    });
    connectionId = row.id;
  } catch (err) {
    if (err instanceof LinkClosedError) return { kind: "link_closed" };
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return { kind: "taken" };
    }
    throw err;
  }

  await recordMetaConnectionEvent({
    providerProfileId: session.providerProfileId,
    connectionId,
    kind: prior ? "reconnected" : "connected",
    actorName,
    detail: { pageId, pageName: page.name, via: session.mode },
  });

  if (!prior || prior.status === "needs_reconnect") {
    // Closes the owner's Needs You item for a stop (a connection removed by
    // Meta's data deletion callback has no row left, so a fresh connect counts).
    await mirrorLeadAdsEvent(session.providerProfileId, {
      kind: "reconnected",
      idempotencyKey: `meta-reconnected:${connectionId}:${(prior?.stoppedAt ?? new Date()).toISOString()}`,
      pageName: page.name,
    });
  }
  if (gapSince) {
    try {
      await (deps.queueGapPull ?? queueGapPullDefault)({ connectionId, gapSince });
    } catch (err) {
      console.error("[meta-connect] gap pull not queued; the daily check covers it", {
        err: String(err).slice(0, 200),
      });
    }
  }

  if (canReadSpend) {
    try {
      await (deps.queueSpendFetch ?? queueSpendFetchAfterConnect)(connectionId);
    } catch (err) {
      console.error("[meta-connect] spend fetch not queued; the daily run covers it", {
        err: String(err).slice(0, 200),
      });
    }
  }

  const routes = await safe(
    () =>
      (deps.syncForms ?? syncFormRoutes)(
        {
          connectionId,
          providerProfileId: session.providerProfileId,
          pageId,
          pageToken,
        },
        forms ? { fetchForms: async () => forms } : {},
      ),
    [] as FormRouteView[],
  );

  return { kind: "connected", connectionId, check, forms: routes };
}
