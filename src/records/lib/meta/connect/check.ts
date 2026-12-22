import { META_CONNECT_SCOPES, type LeadsAccess } from "@/records/lib/meta/connect/graph";

/**
 * The connect check (decision 7): it shows only when something is missing,
 * and names the exact task, permission or setting and where to fix it. An
 * unshared ad account is not blocking: leads come in, spend doesn't show.
 * Pure, so the rules are tested without Meta.
 */

export type CheckItemKey =
  | "advertise"
  | "permissions"
  | "subscribed"
  | "leads_access"
  | "ad_account";

export type CheckItem = {
  key: CheckItemKey;
  ok: boolean;
  /** Whether a missing item stops the connection. Only the ad account is optional. */
  blocking: boolean;
  /** For permissions: the scopes not granted. For leads access: "unknown" when Meta didn't answer. */
  missingScopes?: string[];
  leadsAccess?: LeadsAccess;
  /** For leads access: the Page has no lead forms, so there was nothing to read. */
  noForms?: boolean;
  /** For the ad account: its name, or how many are shared. */
  adAccountName?: string | null;
  adAccountCount?: number;
};

export type ConnectCheck = {
  items: CheckItem[];
  /** Something blocking is missing: the connection is not made. */
  blocked: boolean;
  /** Nothing at all is missing: the check step is skipped. */
  allClear: boolean;
};

export function buildConnectCheck(input: {
  pageTasks: string[];
  grantedScopes: string[];
  subscribed: boolean;
  leadsAccess: LeadsAccess;
  /** False when the Page has no lead forms yet: leads access can't be confirmed. */
  hasForms?: boolean;
  adAccounts: Array<{ id: string; name: string | null }>;
}): ConnectCheck {
  const granted = new Set(input.grantedScopes.map((s) => s.toLowerCase()));
  const missingScopes = META_CONNECT_SCOPES.filter((scope) => !granted.has(scope));
  const noForms = input.hasForms === false;
  const items: CheckItem[] = [
    { key: "advertise", ok: input.pageTasks.includes("ADVERTISE"), blocking: true },
    { key: "permissions", ok: missingScopes.length === 0, blocking: true, missingScopes },
    { key: "subscribed", ok: input.subscribed, blocking: true },
    {
      key: "leads_access",
      // With no form there is nothing to read, so access is never reported as granted.
      ok: noForms ? false : input.leadsAccess === "granted",
      blocking: true,
      leadsAccess: noForms ? "unknown" : input.leadsAccess,
      ...(noForms ? { noForms: true } : {}),
    },
    {
      key: "ad_account",
      ok: input.adAccounts.length > 0,
      blocking: false,
      adAccountName: input.adAccounts.length === 1 ? (input.adAccounts[0]!.name ?? null) : null,
      adAccountCount: input.adAccounts.length,
    },
  ];
  return {
    items,
    blocked: items.some((item) => item.blocking && !item.ok),
    allClear: items.every((item) => item.ok),
  };
}
