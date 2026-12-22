import { graphRequest, MetaGraphError, type MetaAppConfig } from "@/records/lib/meta/connect/graph";

/**
 * Graph reads the daily health check makes. Every call takes an
 * injected `fetch` so tests stay offline; graphRequest gives up after 8
 * seconds and never puts a token in an error.
 *
 * Docs read Nov 29, 2026 (Graph v27.0):
 * - debug_token: called with an app token, `input_token` is the token to
 *   inspect; returns is_valid, expires_at, data_access_expires_at, scopes,
 *   granular_scopes {scope, target_ids}, user_id, profile_id, error {code,
 *   subcode}. https://developers.facebook.com/docs/graph-api/reference/debug_token
 * - Data access expires 90 days after the person was last active;
 *   leads_retrieval is not on Meta's list of permissions that don't expire.
 *   https://developers.facebook.com/docs/facebook-login/auth-vs-data
 * - GET/POST /{page-id}/subscribed_apps with a Page token
 *   (pages_manage_metadata, pages_show_list); POST takes subscribed_fields.
 *   https://developers.facebook.com/docs/graph-api/reference/page/subscribed_apps
 * - GET /{form-id}/leads. Meta documents `filtering` on time_created
 *   (GREATER_THAN a Unix timestamp) only on /{ad-id}/leads, so it is sent
 *   here but never trusted: each lead's created_time is checked too.
 *   https://developers.facebook.com/docs/marketing-api/guides/lead-ads/retrieving
 */

const str = (value: unknown): string | null => {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
};

const unixToDate = (value: unknown): Date | null => {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  // Meta sends 0 for "never expires".
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000) : null;
};

export type DebuggedToken = {
  isValid: boolean;
  /** Null when the token never expires (Meta sends 0). */
  expiresAt: Date | null;
  dataAccessExpiresAt: Date | null;
  scopes: string[];
  /** target ids per scope; null targets means every target. */
  granularScopes: Array<{ scope: string; targetIds: string[] | null }>;
  userId: string | null;
  errorCode: number | null;
  errorSubcode: number | null;
};

/** The app token Graph accepts for debug_token: "{app-id}|{app-secret}". Never logged. */
export function appAccessToken(app: Pick<MetaAppConfig, "appId" | "appSecret">): string {
  return `${app.appId}|${app.appSecret}`;
}

export async function debugMetaToken(
  inputToken: string,
  app: Pick<MetaAppConfig, "appId" | "appSecret">,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<DebuggedToken> {
  const res = await graphRequest(
    "GET",
    "debug_token",
    { input_token: inputToken, access_token: appAccessToken(app) },
    fetchImpl,
  );
  const data = (res.data ?? {}) as Record<string, unknown>;
  const error = (data.error ?? null) as { code?: unknown; subcode?: unknown } | null;
  const granular = Array.isArray(data.granular_scopes) ? data.granular_scopes : [];
  return {
    isValid: data.is_valid === true,
    expiresAt: unixToDate(data.expires_at),
    dataAccessExpiresAt: unixToDate(data.data_access_expires_at),
    scopes: Array.isArray(data.scopes)
      ? data.scopes.map((s) => str(s)?.toLowerCase()).filter((s): s is string => Boolean(s))
      : [],
    granularScopes: granular
      .map((g) => g as { scope?: unknown; target_ids?: unknown })
      .map((g) => ({
        scope: str(g.scope)?.toLowerCase() ?? "",
        targetIds: Array.isArray(g.target_ids)
          ? g.target_ids.map(str).filter((t): t is string => Boolean(t))
          : null,
      }))
      .filter((g) => g.scope.length > 0),
    userId: str(data.user_id),
    errorCode: typeof error?.code === "number" ? error.code : null,
    errorSubcode: typeof error?.subcode === "number" ? error.subcode : null,
  };
}

/** The Page itself, read with its token: proves the token still reaches the Page. */
export async function readPage(
  pageId: string,
  pageToken: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ id: string; name: string | null }> {
  const data = await graphRequest(
    "GET",
    encodeURIComponent(pageId),
    { fields: "id,name", access_token: pageToken },
    fetchImpl,
  );
  return { id: str(data.id) ?? pageId, name: str(data.name) };
}

/**
 * Whether Village's app is on the Page for `leadgen` webhooks. Meta lists the
 * Page's apps; Village is the row with its app id (rows without an id are
 * read as Village's only when they are the one row, since a Page token is
 * Village's own).
 */
export async function isSubscribedToLeadgen(
  pageId: string,
  pageToken: string,
  appId: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<boolean> {
  const data = await graphRequest(
    "GET",
    `${encodeURIComponent(pageId)}/subscribed_apps`,
    { access_token: pageToken },
    fetchImpl,
  );
  const rows = (Array.isArray(data.data) ? data.data : []).map(
    (row) => row as { id?: unknown; subscribed_fields?: unknown },
  );
  const ours =
    rows.find((row) => str(row.id) === appId) ??
    (rows.length === 1 && !str(rows[0]!.id) ? rows[0] : undefined);
  if (!ours) return false;
  const fields = Array.isArray(ours.subscribed_fields) ? ours.subscribed_fields : [];
  return fields.some((f) => str(f) === "leadgen");
}

export type PulledLead = { id: string; createdTime: Date | null };

const MAX_LEAD_PAGES = 10;

/**
 * Lead ids on a form created after `since`, newest first as Meta returns
 * them, up to 10 pages of 100. The full lead is read later, one by one,
 * through the same path a webhook takes. A lead older than `since`, or with
 * no readable created_time, is never returned: if Meta ignores the filter on
 * a form, a lead from before the connection must not get a first text now.
 */
export async function listFormLeadsSince(
  formId: string,
  pageToken: string,
  since: Date,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<PulledLead[]> {
  const leads: PulledLead[] = [];
  let after: string | null = null;
  const filtering = JSON.stringify([
    {
      field: "time_created",
      operator: "GREATER_THAN",
      value: Math.floor(since.getTime() / 1000),
    },
  ]);
  for (let page = 0; page < MAX_LEAD_PAGES; page += 1) {
    const params: Record<string, string> = {
      fields: "id,created_time",
      filtering,
      limit: "100",
      access_token: pageToken,
    };
    if (after) params.after = after;
    const data = await graphRequest(
      "GET",
      `${encodeURIComponent(formId)}/leads`,
      params,
      fetchImpl,
    );
    const rows = Array.isArray(data.data) ? data.data : [];
    let older = 0;
    for (const raw of rows) {
      const row = raw as { id?: unknown; created_time?: unknown };
      const id = str(row.id);
      if (!id) continue;
      const created = str(row.created_time);
      const at = created ? new Date(created) : null;
      if (!at || Number.isNaN(at.getTime()) || at.getTime() <= since.getTime()) {
        older += 1;
        continue;
      }
      leads.push({ id, createdTime: at });
    }
    const paging = data.paging as { cursors?: { after?: unknown }; next?: unknown } | undefined;
    after = paging?.next ? str(paging.cursors?.after) : null;
    // Newest first: a page with nothing new means the rest are older still.
    if (!after || (rows.length > 0 && older === rows.length)) break;
  }
  return leads;
}

export { MetaGraphError };
