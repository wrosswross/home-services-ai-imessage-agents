import { META_GRAPH_BASE, META_GRAPH_VERSION } from "@/records/lib/meta/graph-version";

/**
 * Graph API calls the connect flow makes (Facebook Login for Business, the
 * Page, its lead forms, the webhook subscription and test leads). Every call
 * takes an injected `fetch` so tests stay offline, gives up after 8 seconds,
 * and never puts a token or the app secret in an error message.
 *
 * Docs read Nov 29, 2026: Facebook Login for Business (config_id), the manual
 * login flow (dialog/oauth, code exchange), long-lived tokens
 * (fb_exchange_token, /{user}/accounts), Webhooks for Lead Ads
 * (subscribed_apps, ADVERTISE task), Retrieving Leads (/{form}/leads), Lead
 * forms (leadgen_forms, questions) and Testing (POST /{form}/test_leads, one
 * per form, only the lead's owner can delete it).
 */

const TIMEOUT_MS = 8000;

/**
 * The permission set Meta's dialog asks for (decision 5). The Login for
 * Business configuration in the App Dashboard holds the real list; this is
 * what the check compares the granted scopes against.
 */
export const META_CONNECT_SCOPES = [
  "leads_retrieval",
  "pages_manage_ads",
  "pages_manage_metadata",
  "pages_show_list",
  "pages_read_engagement",
  "ads_management",
  "ads_read",
  "business_management",
] as const;

export type MetaGraphErrorInfo = {
  status: number;
  code: number | null;
  subcode: number | null;
  /** Meta's own message, trimmed. Never includes the token (it is sent in the URL or body, not echoed). */
  message: string;
};

export class MetaGraphError extends Error {
  constructor(readonly info: MetaGraphErrorInfo) {
    super(`graph ${info.status}${info.code !== null ? ` code ${info.code}` : ""}`);
    this.name = "MetaGraphError";
  }

  get retryable(): boolean {
    return this.info.status >= 500 || this.info.status === 429 || this.info.status === 0;
  }
}

export type MetaAppConfig = {
  appId: string;
  appSecret: string;
  /** Facebook Login for Business configuration id (App Dashboard, Facebook Login for Business, Configurations). */
  configId: string;
};

/** META_APP_ID, META_APP_SECRET, META_LOGIN_CONFIG_ID; null until all are set. Read per call so tests can stub env. */
export function readMetaAppConfig(): MetaAppConfig | null {
  const appId = process.env.META_APP_ID?.trim();
  const appSecret = process.env.META_APP_SECRET?.trim();
  const configId = process.env.META_LOGIN_CONFIG_ID?.trim();
  if (!appId || !appSecret || !configId) return null;
  return { appId, appSecret, configId };
}

/**
 * Where Meta sends the browser back. Must be listed in the app's Valid OAuth
 * Redirect URIs. Built from NEXT_PUBLIC_SITE_URL, never from the request's
 * Host header, so a forged host can't steer the code to another address.
 * Read per call so tests can stub env.
 */
export function metaConnectRedirectUri(): string {
  const site = (process.env.NEXT_PUBLIC_SITE_URL?.trim() || "https://village.example.com").replace(
    /\/+$/,
    "",
  );
  return `${site}/api/meta/connect/callback`;
}

/**
 * Meta's login dialog with the Login for Business configuration. `config_id`
 * replaces `scope`; `response_type=code` so the token is exchanged on the
 * server and never reaches the browser.
 */
export function buildLoginDialogUrl(args: {
  appId: string;
  configId: string;
  redirectUri: string;
  state: string;
}): string {
  const params = new URLSearchParams({
    client_id: args.appId,
    config_id: args.configId,
    redirect_uri: args.redirectUri,
    state: args.state,
    response_type: "code",
    override_default_response_type: "true",
  });
  return `https://www.facebook.com/${META_GRAPH_VERSION}/dialog/oauth?${params.toString()}`;
}

const str = (value: unknown): string | null => {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
};

const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** One Graph call. Exported for the daily health check (src/lib/meta/health). */
export async function graphRequest(
  method: "GET" | "POST" | "DELETE",
  path: string,
  params: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<Record<string, unknown>> {
  const query = new URLSearchParams(params);
  const url =
    method === "GET"
      ? `${META_GRAPH_BASE}/${path}?${query.toString()}`
      : `${META_GRAPH_BASE}/${path}`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method,
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...(method === "GET"
        ? {}
        : {
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: query.toString(),
          }),
    });
  } catch {
    throw new MetaGraphError({ status: 0, code: null, subcode: null, message: "network" });
  }
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const error = data?.error as
    | { code?: unknown; error_subcode?: unknown; message?: unknown }
    | undefined;
  if (!response.ok || !data || error) {
    throw new MetaGraphError({
      status: response.status,
      code: num(error?.code),
      subcode: num(error?.error_subcode),
      message: (str(error?.message) ?? "").slice(0, 200),
    });
  }
  return data;
}

/** Code from Meta's redirect -> a short-lived user token. redirect_uri must match the dialog's. */
export async function exchangeCodeForUserToken(
  args: { code: string; redirectUri: string; app: MetaAppConfig },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<string> {
  const data = await graphRequest(
    "GET",
    "oauth/access_token",
    {
      client_id: args.app.appId,
      client_secret: args.app.appSecret,
      redirect_uri: args.redirectUri,
      code: args.code,
    },
    fetchImpl,
  );
  const token = str(data.access_token);
  if (!token)
    throw new MetaGraphError({ status: 200, code: null, subcode: null, message: "no token" });
  return token;
}

/**
 * Short-lived user token -> long-lived (about 60 days). Page tokens read with
 * it have no set expiry. `expiresAt` comes from the response's expires_in
 * (seconds); null when Meta leaves it out.
 */
export async function exchangeForLongLivedUserToken(
  args: { userToken: string; app: MetaAppConfig; now?: Date },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ token: string; expiresAt: Date | null }> {
  const data = await graphRequest(
    "GET",
    "oauth/access_token",
    {
      grant_type: "fb_exchange_token",
      client_id: args.app.appId,
      client_secret: args.app.appSecret,
      fb_exchange_token: args.userToken,
    },
    fetchImpl,
  );
  const token = str(data.access_token);
  if (!token)
    throw new MetaGraphError({ status: 200, code: null, subcode: null, message: "no token" });
  const seconds = Number(data.expires_in);
  const expiresAt =
    Number.isFinite(seconds) && seconds > 0
      ? new Date((args.now ?? new Date()).getTime() + seconds * 1000)
      : null;
  return { token, expiresAt };
}

export type MetaUser = { id: string; name: string | null };

export async function fetchMetaUser(
  userToken: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<MetaUser> {
  const data = await graphRequest(
    "GET",
    "me",
    { fields: "id,name", access_token: userToken },
    fetchImpl,
  );
  const id = str(data.id);
  if (!id)
    throw new MetaGraphError({ status: 200, code: null, subcode: null, message: "no user id" });
  return { id, name: str(data.name) };
}

/** Scopes the person granted (status "granted"), lowercased. */
export async function fetchGrantedScopes(
  userToken: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<string[]> {
  const data = await graphRequest("GET", "me/permissions", { access_token: userToken }, fetchImpl);
  const rows = Array.isArray(data.data) ? data.data : [];
  return rows
    .map((row) => row as { permission?: unknown; status?: unknown })
    .filter((row) => row.status === "granted")
    .map((row) => str(row.permission)?.toLowerCase())
    .filter((scope): scope is string => Boolean(scope));
}

export type MetaManagedPage = {
  id: string;
  name: string;
  /** Page token, long-lived when read with a long-lived user token. Never sent to a browser. */
  accessToken: string | null;
  /** Page tasks the person can do ("ADVERTISE", "MANAGE", ...), uppercase. */
  tasks: string[];
  instagramUsername: string | null;
};

/** Pages the signed-in person has a role on, with their Page tokens and tasks. */
export async function fetchManagedPages(
  userToken: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<MetaManagedPage[]> {
  const read = (fields: string) =>
    graphRequest(
      "GET",
      "me/accounts",
      { fields, limit: "100", access_token: userToken },
      fetchImpl,
    );
  let data: Record<string, unknown>;
  try {
    data = await read("id,name,access_token,tasks,instagram_business_account{username}");
  } catch (err) {
    // The Instagram username is a nicety; if Meta refuses that field (it can
    // want an Instagram permission Village doesn't ask for), list the Pages without it.
    if (err instanceof MetaGraphError && err.retryable) throw err;
    data = await read("id,name,access_token,tasks");
  }
  const rows = Array.isArray(data.data) ? data.data : [];
  const pages: MetaManagedPage[] = [];
  for (const raw of rows) {
    const row = raw as Record<string, unknown>;
    const id = str(row.id);
    if (!id) continue;
    const ig = row.instagram_business_account as { username?: unknown } | undefined;
    pages.push({
      id,
      name: (str(row.name) ?? id).slice(0, 200),
      accessToken: str(row.access_token),
      tasks: Array.isArray(row.tasks)
        ? row.tasks.map((task) => str(task)?.toUpperCase()).filter((t): t is string => Boolean(t))
        : [],
      instagramUsername: str(ig?.username)?.slice(0, 100) ?? null,
    });
  }
  return pages;
}

export type MetaAdAccount = { id: string; name: string | null };

/** Ad accounts shared with the person. Optional for leads: only cost per lead needs one. */
export async function fetchAdAccounts(
  userToken: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<MetaAdAccount[]> {
  const data = await graphRequest(
    "GET",
    "me/adaccounts",
    { fields: "id,name", limit: "25", access_token: userToken },
    fetchImpl,
  );
  const rows = Array.isArray(data.data) ? data.data : [];
  return rows
    .map((raw) => raw as Record<string, unknown>)
    .map((row) => ({ id: str(row.id) ?? "", name: str(row.name) }))
    .filter((row) => row.id.length > 0);
}

/** Installs Village's app on the Page for `leadgen` webhooks. Needs a Page token from someone with ADVERTISE. */
export async function subscribePageToLeadgen(
  pageId: string,
  pageToken: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<boolean> {
  const data = await graphRequest(
    "POST",
    `${encodeURIComponent(pageId)}/subscribed_apps`,
    { subscribed_fields: "leadgen", access_token: pageToken },
    fetchImpl,
  );
  return data.success === true || data.success === "true";
}

export type MetaFormQuestion = {
  key: string;
  type: string;
  label: string | null;
  options: Array<{ key: string | null; value: string }>;
};

export type MetaLeadForm = {
  id: string;
  name: string;
  /** "ACTIVE", "ARCHIVED", or another status Meta adds later. */
  status: string;
  questions: MetaFormQuestion[];
};

/** Every lead form on the Page, with its questions. Follows Meta's paging up to 5 pages. */
export async function fetchLeadForms(
  pageId: string,
  pageToken: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<MetaLeadForm[]> {
  const forms: MetaLeadForm[] = [];
  let after: string | null = null;
  for (let page = 0; page < 5; page += 1) {
    const params: Record<string, string> = {
      fields: "id,name,status,questions",
      limit: "50",
      access_token: pageToken,
    };
    if (after) params.after = after;
    const data = await graphRequest(
      "GET",
      `${encodeURIComponent(pageId)}/leadgen_forms`,
      params,
      fetchImpl,
    );
    const rows = Array.isArray(data.data) ? data.data : [];
    for (const raw of rows) {
      const row = raw as Record<string, unknown>;
      const id = str(row.id);
      if (!id) continue;
      const questions = Array.isArray(row.questions) ? row.questions : [];
      forms.push({
        id,
        name: (str(row.name) ?? `Form ${id}`).slice(0, 200),
        status: (str(row.status) ?? "ACTIVE").toUpperCase(),
        questions: questions
          .map((q) => q as Record<string, unknown>)
          .map((q) => ({
            key: str(q.key) ?? "",
            type: (str(q.type) ?? "CUSTOM").toUpperCase(),
            label: str(q.label),
            options: Array.isArray(q.options)
              ? q.options
                  .map((o) => o as Record<string, unknown>)
                  .map((o) => ({ key: str(o.key), value: str(o.value) ?? "" }))
                  .filter((o) => o.value.length > 0)
              : [],
          }))
          .filter((q) => q.key.length > 0),
      });
    }
    const paging = data.paging as { cursors?: { after?: unknown }; next?: unknown } | undefined;
    after = paging?.next ? str(paging.cursors?.after) : null;
    if (!after) break;
  }
  return forms;
}

/**
 * The form's custom disclaimer checkboxes (key and text), from its legal
 * content. Null when Meta won't say (a field it no longer serves, a
 * permission error, a timeout): the caller keeps what it had. Meta's form
 * reference lists `custom_disclaimer.checkboxes` with `key` and `text` on
 * create; reading them back through `legal_content` is not in the docs that
 * load today, so a failure here never blocks a sync.
 */
export async function fetchFormDisclaimerCheckboxes(
  formId: string,
  pageToken: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<Array<{ key: string | null; text: string | null }> | null> {
  try {
    const data = await graphRequest(
      "GET",
      encodeURIComponent(formId),
      {
        fields: "legal_content{custom_disclaimer{checkboxes{key,text}}}",
        access_token: pageToken,
      },
      fetchImpl,
    );
    const legal = (data.legal_content ?? {}) as { custom_disclaimer?: unknown };
    const disclaimer = (legal.custom_disclaimer ?? {}) as { checkboxes?: unknown };
    const raw = disclaimer.checkboxes;
    const rows = Array.isArray(raw)
      ? raw
      : Array.isArray((raw as { data?: unknown } | undefined)?.data)
        ? ((raw as { data: unknown[] }).data as unknown[])
        : [];
    return rows.map((row) => {
      const r = (row ?? {}) as { key?: unknown; text?: unknown };
      return { key: str(r.key), text: str(r.text) };
    });
  } catch {
    return null;
  }
}

export type LeadsAccess = "granted" | "missing" | "unknown";

/** Meta's throttling codes: they come back as a 400, but say nothing about access. */
export const META_RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80001, 80002, 80003, 80004, 80005]);

/**
 * Whether Village can read this form's leads. Meta documents no error code for
 * missing leads access (Leads Access Manager), and the form id came from
 * Meta's own list a moment ago, so any refusal of a one-lead read (a 4xx that
 * isn't throttling) counts as missing. A network error, a 5xx or throttling is
 * unknown. A form with no leads yet reads as an empty list, which is granted.
 */
export async function checkFormLeadsAccess(
  formId: string,
  pageToken: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<LeadsAccess> {
  try {
    await graphRequest(
      "GET",
      `${encodeURIComponent(formId)}/leads`,
      { fields: "id", limit: "1", access_token: pageToken },
      fetchImpl,
    );
    return "granted";
  } catch (err) {
    if (!(err instanceof MetaGraphError) || err.retryable) return "unknown";
    const { code, status } = err.info;
    if (code !== null && META_RATE_LIMIT_CODES.has(code)) return "unknown";
    if (status >= 400 && status < 500) return "missing";
    return "unknown";
  }
}

export type TestLeadResult =
  | { ok: true; leadId: string }
  /** The form already has a test lead Village can't delete (someone else made it). */
  | { ok: false; reason: "exists" }
  | { ok: false; reason: "failed" };

/**
 * Sends one test lead to the form through the API (Meta's testing tool can't
 * be used in development mode). Meta allows one per form: when one exists,
 * Village deletes the ones it can (only a lead's owner can) and tries once more.
 */
export async function createFormTestLead(
  formId: string,
  pageToken: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<TestLeadResult> {
  const create = async (): Promise<string | null> => {
    const data = await graphRequest(
      "POST",
      `${encodeURIComponent(formId)}/test_leads`,
      { access_token: pageToken },
      fetchImpl,
    );
    return str(data.id);
  };
  try {
    const id = await create();
    return id ? { ok: true, leadId: id } : { ok: false, reason: "failed" };
  } catch (err) {
    if (err instanceof MetaGraphError && err.retryable) return { ok: false, reason: "failed" };
  }

  let existing: string[] = [];
  try {
    const data = await graphRequest(
      "GET",
      `${encodeURIComponent(formId)}/test_leads`,
      { fields: "id", limit: "25", access_token: pageToken },
      fetchImpl,
    );
    existing = (Array.isArray(data.data) ? data.data : [])
      .map((row) => str((row as { id?: unknown }).id))
      .filter((id): id is string => Boolean(id));
  } catch {
    return { ok: false, reason: "failed" };
  }
  if (existing.length === 0) return { ok: false, reason: "failed" };

  let deletedAll = true;
  for (const id of existing) {
    try {
      await graphRequest("DELETE", encodeURIComponent(id), { access_token: pageToken }, fetchImpl);
    } catch {
      deletedAll = false;
    }
  }
  if (!deletedAll) return { ok: false, reason: "exists" };
  try {
    const id = await create();
    return id ? { ok: true, leadId: id } : { ok: false, reason: "failed" };
  } catch {
    return { ok: false, reason: "failed" };
  }
}
