import type { LeadgenChange } from "@/records/lib/meta/lead-ads";
import type { MetaLeadAdsConfig } from "@/records/lib/meta/process-lead-ad";

/**
 * Which Village account a leadgen webhook change belongs to. Meta sends every
 * subscribed Page's leads to the one app webhook, so the Page id decides the
 * account, never the env alone. In order:
 *
 * 1. `connection`: an active meta_page_connections row for the Page.
 *    Its token and texting mode come from the row.
 * 2. `village`: Village's own Page (META_VILLAGE_PAGE_ID). Uses the env config
 *    (META_PAGE_ACCESS_TOKEN, META_LEADS_PROVIDER_PROFILE_ID).
 * 3. `ignored`: any other Page, or a connection that is not active. Logged and
 *    acknowledged with a 200 so Meta stops resending; the daily check
 * pulls a reconnected Page's missed leads.
 * 4. `deferred`: an active connection whose token can't be read (META_TOKEN_KEY
 *    missing or wrong). Acknowledged with a 200 and left for the daily check,
 *    because Meta's retries would fail the same way.
 *
 * A failed connection lookup (the table not migrated yet, the database down)
 * counts as no connection, so Village's own Page keeps working on the env
 * config and Meta is never asked to retry for it. With META_VILLAGE_PAGE_ID
 * unset, a Page with no connection routes to `village`, as it did before
 * connections existed.
 */
export type LeadgenRoute =
  | { kind: "connection"; config: MetaLeadAdsConfig }
  | { kind: "village" }
  | {
      kind: "ignored";
      reason: "other_page" | "no_page_id" | "connection_not_active";
      connectionId: string | null;
    }
  | { kind: "deferred"; connectionId: string; reason: string };

/** The fields routing reads from a meta_page_connections row. */
export type RoutableConnection = {
  id: string;
  providerProfileId: string;
  status: "active" | "needs_reconnect" | "disconnected";
  tokenCiphertext: string;
  textingMode: "all" | "checkbox";
};

export type RouteDeps = {
  findConnection: (pageId: string) => Promise<RoutableConnection | null>;
  decryptToken: (ciphertext: string) => string;
};

let warnedUnset = false;

/** META_VILLAGE_PAGE_ID, trimmed; null when unset. Logs once per instance when unset. */
export function readVillagePageId(): string | null {
  const pageId = process.env.META_VILLAGE_PAGE_ID?.trim() || null;
  if (!pageId && !warnedUnset) {
    warnedUnset = true;
    console.warn(
      "[meta-leadgen] META_VILLAGE_PAGE_ID is not set; leads from Pages with no connection go to the env account",
    );
  }
  return pageId;
}

/** Test hook: lets a test see the one-time warning again. */
export function resetVillagePageIdWarning(): void {
  warnedUnset = false;
}

/** The env fallback alone: Village's own Page, or every Page while the env var is unset. */
export function routeLeadgenChange(
  change: Pick<LeadgenChange, "pageId">,
  villagePageId: string | null,
): Extract<LeadgenRoute, { kind: "village" | "ignored" }> {
  if (!villagePageId) return { kind: "village" };
  if (!change.pageId) return { kind: "ignored", reason: "no_page_id", connectionId: null };
  return change.pageId === villagePageId
    ? { kind: "village" }
    : { kind: "ignored", reason: "other_page", connectionId: null };
}

/** Connection by Page id first, then the env fallback. Never throws. */
export async function resolveLeadgenRoute(
  change: Pick<LeadgenChange, "pageId">,
  villagePageId: string | null,
  deps: RouteDeps,
): Promise<LeadgenRoute> {
  if (change.pageId) {
    let connection: RoutableConnection | null = null;
    try {
      connection = await deps.findConnection(change.pageId);
    } catch (err) {
      console.error("[meta-leadgen] connection lookup failed; using env routing", {
        pageId: change.pageId,
        err: String(err).slice(0, 200),
      });
    }
    if (connection) {
      if (connection.status !== "active") {
        return { kind: "ignored", reason: "connection_not_active", connectionId: connection.id };
      }
      let pageAccessToken: string;
      try {
        pageAccessToken = deps.decryptToken(connection.tokenCiphertext);
      } catch (err) {
        // Never log the ciphertext; the error names only what went wrong.
        const reason = err instanceof Error ? err.message : "decrypt failed";
        return {
          kind: "deferred",
          connectionId: connection.id,
          reason: `token: ${reason}`.slice(0, 200),
        };
      }
      return {
        kind: "connection",
        config: {
          pageAccessToken,
          providerProfileId: connection.providerProfileId,
          connectionId: connection.id,
          textingMode: connection.textingMode,
        },
      };
    }
  }
  return routeLeadgenChange(change, villagePageId);
}
