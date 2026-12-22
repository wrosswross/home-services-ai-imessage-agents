import {
  META_RATE_LIMIT_CODES,
  MetaGraphError,
  type MetaAppConfig,
} from "@/records/lib/meta/connect/graph";
import { subscribePageToLeadgen } from "@/records/lib/meta/connect/graph";
import {
  debugMetaToken,
  isSubscribedToLeadgen,
  readPage,
  type DebuggedToken,
} from "@/records/lib/meta/health/graph-health";

/**
 * Why a connection stopped, as statusReason. Each maps to what the
 * owner and the connector are told:
 * - signed_out: password change, session ended, token no longer valid
 * - app_removed: the connector removed Village in Facebook settings
 * - permission_missing: a permission was turned off in Facebook's dialog
 * - page_access_lost: the connector lost their role on the Page, or the Page is gone
 * - leads_access_blocked: Leads Access Manager stops Village reading leads
 * - data_access_expired: Meta's 90 days since the connector last signed in through Village
 */
export type MetaStopReason =
  | "signed_out"
  | "app_removed"
  | "permission_missing"
  | "page_access_lost"
  | "leads_access_blocked"
  | "data_access_expired";

export const META_STOP_REASONS: readonly MetaStopReason[] = [
  "signed_out",
  "app_removed",
  "permission_missing",
  "page_access_lost",
  "leads_access_blocked",
  "data_access_expired",
];

/** Without these Village can't receive or read the Page's leads. ads_* only feed Analytics. */
export const META_REQUIRED_SCOPES = [
  "leads_retrieval",
  "pages_manage_metadata",
  "pages_show_list",
  "pages_manage_ads",
  "pages_read_engagement",
] as const;

export type Assessment =
  | {
      kind: "ok";
      dataAccessExpiresAt: Date | null;
      scopes: string[] | null;
      /** The Page was unsubscribed and Village subscribed it again. */
      resubscribed: boolean;
      /** Subscribing failed; leads still arrive through the daily pull. */
      subscribeError: string | null;
    }
  | { kind: "broken"; reason: MetaStopReason; detail: string }
  /**
   * Meta refused with an error that doesn't name access for certain (a plain
   * 4xx, e.g. code 100). A stop only when the next check sees it again.
   */
  | { kind: "suspect"; reason: MetaStopReason; detail: string }
  /** Meta didn't answer (network, 5xx, throttling, app token unset): try tomorrow, tell no one. */
  | { kind: "unknown"; detail: string };

export type AssessDeps = {
  debugToken?: typeof debugMetaToken;
  readPage?: typeof readPage;
  isSubscribed?: typeof isSubscribedToLeadgen;
  subscribe?: typeof subscribePageToLeadgen;
};

/** Meta's session subcodes: 458 is "the app was removed"; the rest end the session. */
const APP_REMOVED_SUBCODE = 458;

/** Meta's "unknown" (1) and "service" (2) errors: temporary, whatever the HTTP status. */
const TRANSIENT_CODES = new Set([1, 2]);

/** An auth or access error from Meta, read as a stop reason; null when it says nothing about access. */
export function reasonFromGraphError(err: unknown): MetaStopReason | null {
  if (!(err instanceof MetaGraphError) || err.retryable) return null;
  const { code, subcode, status } = err.info;
  if (code !== null && META_RATE_LIMIT_CODES.has(code)) return null;
  if (code !== null && TRANSIENT_CODES.has(code)) return null;
  if (code === 190) return subcode === APP_REMOVED_SUBCODE ? "app_removed" : "signed_out";
  // 10 and 200-299 are permission errors: on a Page token the person's access is gone.
  if (code === 10 || (code !== null && code >= 200 && code < 300)) return "page_access_lost";
  if (status >= 400 && status < 500) return "page_access_lost";
  return null;
}

/**
 * Whether a refusal stops the connection on first sight: a dead session (190)
 * or a permission error (10, 200-299). Any other 4xx is only suspect, so one
 * odd answer from Meta never texts the owner.
 */
export function isDefinitiveGraphError(err: unknown): boolean {
  if (!(err instanceof MetaGraphError)) return false;
  const { code } = err.info;
  return code === 190 || code === 10 || (code !== null && code >= 200 && code < 300);
}

const describe = (err: unknown): string =>
  err instanceof MetaGraphError
    ? `graph ${err.info.status}${err.info.code !== null ? ` code ${err.info.code}` : ""}${err.info.subcode !== null ? `/${err.info.subcode}` : ""}`
    : "error";

function fromToken(token: DebuggedToken, pageId: string, now: Date): Assessment | null {
  if (!token.isValid) {
    return {
      kind: "broken",
      reason: token.errorSubcode === APP_REMOVED_SUBCODE ? "app_removed" : "signed_out",
      detail: `token invalid${token.errorCode !== null ? ` code ${token.errorCode}` : ""}${token.errorSubcode !== null ? `/${token.errorSubcode}` : ""}`,
    };
  }
  if (token.dataAccessExpiresAt && token.dataAccessExpiresAt.getTime() <= now.getTime()) {
    return { kind: "broken", reason: "data_access_expired", detail: "data access expired" };
  }
  if (token.scopes.length > 0) {
    const missing = META_REQUIRED_SCOPES.filter((s) => !token.scopes.includes(s));
    if (missing.length > 0) {
      return {
        kind: "broken",
        reason: "permission_missing",
        detail: `missing ${missing.join(",")}`,
      };
    }
  }
  // A Page-scoped grant that no longer names this Page: the connector unticked it in the dialog.
  const pageScoped = token.granularScopes.filter(
    (g) => (META_REQUIRED_SCOPES as readonly string[]).includes(g.scope) && g.targetIds !== null,
  );
  if (
    pageScoped.some(
      (g) => g.targetIds !== null && g.targetIds.length > 0 && !g.targetIds.includes(pageId),
    )
  ) {
    return { kind: "broken", reason: "page_access_lost", detail: "page not in granted targets" };
  }
  return null;
}

/**
 * The token and Page half of the daily check: debug_token, the Page itself,
 * and the webhook subscription (re-subscribed silently when it's off). The
 * lead pull runs after this, in check-connection.ts.
 */
export async function assessConnection(
  args: { pageId: string; pageToken: string; app: MetaAppConfig | null; now?: Date },
  deps: AssessDeps = {},
): Promise<Assessment> {
  const now = args.now ?? new Date();
  let dataAccessExpiresAt: Date | null = null;
  let scopes: string[] | null = null;

  if (args.app) {
    try {
      const token = await (deps.debugToken ?? debugMetaToken)(args.pageToken, args.app);
      const verdict = fromToken(token, args.pageId, now);
      if (verdict) return verdict;
      dataAccessExpiresAt = token.dataAccessExpiresAt;
      scopes = token.scopes.length > 0 ? token.scopes : null;
    } catch (err) {
      // A refused debug_token is about the app token, not the connection.
      return { kind: "unknown", detail: `debug_token ${describe(err)}` };
    }
  }

  try {
    await (deps.readPage ?? readPage)(args.pageId, args.pageToken);
  } catch (err) {
    const reason = reasonFromGraphError(err);
    if (!reason) return { kind: "unknown", detail: `page ${describe(err)}` };
    return isDefinitiveGraphError(err)
      ? { kind: "broken", reason, detail: `page ${describe(err)}` }
      : { kind: "suspect", reason, detail: `page ${describe(err)}` };
  }

  let resubscribed = false;
  let subscribeError: string | null = null;
  if (args.app) {
    try {
      const subscribed = await (deps.isSubscribed ?? isSubscribedToLeadgen)(
        args.pageId,
        args.pageToken,
        args.app.appId,
      );
      if (!subscribed) {
        resubscribed = await (deps.subscribe ?? subscribePageToLeadgen)(
          args.pageId,
          args.pageToken,
        );
        if (!resubscribed) subscribeError = "subscribe returned false";
      }
    } catch (err) {
      // Not a stop: Meta's docs and its dialog disagree on which Page task may
      // subscribe, and the daily pull still brings the leads in.
      subscribeError = `subscribed_apps ${describe(err)}`;
    }
  }

  return { kind: "ok", dataAccessExpiresAt, scopes, resubscribed, subscribeError };
}
