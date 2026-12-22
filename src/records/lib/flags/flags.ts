/**
 * Short-lived rollout flags (not paid-plan entitlements).
 *
 * Lives outside `src/lib/tier/` on purpose: tier helpers gate what a plan
 * includes and fail closed. These flags gate temporary UI rollouts and fail
 * open to the known-good path. Never import from `@/lib/tier` here,
 * and never use a feature flag to gate a paid feature.
 *
 * `ia-shell` is on for every user. Set `NEXT_PUBLIC_FLAG_IA_SHELL=false`
 * (or `0`) only to force the legacy nav (tests / emergency rollback).
 *
 * Env access stays a static literal so Next inlines it for client bundles.
 */

export type FeatureFlagKey =
  | "ia-shell"
  | "vinny-celebrations"
  | "simplified-comms-ia"
  | "simplified-provider-forms"
  | "needs-you-focus"
  | "settings-redesign"
  | "express-signup"
  | "autopay";

export interface FeatureFlagDefinition {
  readonly key: FeatureFlagKey;
  /** Build-time public env var that enables the flag. */
  readonly envVar: string;
  readonly description: string;
  /** ISO `YYYY-MM-DD`. After this date the flag and its legacy branch must be deleted. */
  readonly removeBy: string;
}

export const FEATURE_FLAGS: Record<FeatureFlagKey, FeatureFlagDefinition> = {
  "ia-shell": {
    key: "ia-shell",
    envVar: "NEXT_PUBLIC_FLAG_IA_SHELL",
    // The shell is on for everyone. Delete the flag and the legacy nav by then.
    removeBy: "2027-02-01",
    description:
      "Gates the new information-architecture navigation shell (new mobile tab bar, right nav drawer, new sidebar tree). On for everyone. Set the env var to false/0 to force the legacy nav. The PR that deletes the legacy nav must also delete this flag.",
  },
  "vinny-celebrations": {
    key: "vinny-celebrations",
    envVar: "NEXT_PUBLIC_FLAG_VINNY_CELEBRATIONS",
    removeBy: "2027-02-01",
    description:
      "Gates provider-only Vinny Rooms, Stamps, Notes, and Marks. Off by default until the complete celebration system has passed visual QA.",
  },
  "simplified-comms-ia": {
    key: "simplified-comms-ia",
    envVar: "NEXT_PUBLIC_FLAG_SIMPLIFIED_COMMS_IA",
    removeBy: "2027-02-01",
    description:
      "Gates the simplified communication IA (Needs You workspace, Messages archive, contextual Activity). Off by default. Set the env var to true/1 to opt in. Absent or malformed stays off so rollback is the default.",
  },
  "simplified-provider-forms": {
    key: "simplified-provider-forms",
    envVar: "NEXT_PUBLIC_FLAG_SIMPLIFIED_PROVIDER_FORMS",
    removeBy: "2027-03-01",
    description:
      "Gates the simplified provider forms (job, customer, quote, invoice, expense, service, recurring work). Off by default. Set the env var to true/1 to opt in. Absent or malformed stays off so rollback is the default.",
  },
  "needs-you-focus": {
    key: "needs-you-focus",
    envVar: "NEXT_PUBLIC_FLAG_NEEDS_YOU_FOCUS",
    removeBy: "2027-06-01",
    description:
      "Gates the Needs You Focus pane and mobile sheet. Off by default. Set the env var to true/1 to opt in. Absent or malformed stays off so rollback is the default. Also requires simplified-comms-ia.",
  },
  "express-signup": {
    key: "express-signup",
    envVar: "NEXT_PUBLIC_FLAG_EXPRESS_SIGNUP",
    removeBy: "2027-01-15",
    description:
      "Gates the express owner signup at /signup (build the page first, save with a texted code, go live). On for everyone. Set the env var to false/0 to bring back the old signup form; /signup?flow=classic shows it for one visit. The PR that deletes the old signup form must also delete this flag.",
  },
  autopay: {
    key: "autopay",
    envVar: "NEXT_PUBLIC_FLAG_AUTOPAY",
    removeBy: "2027-04-01",
    description:
      "Rollout gate for card on file and autopay. Off by default and off in production. Set the env var to true/1 to opt in. This is not the entitlement: the `autopay` plan feature in src/lib/tier still decides which plans get it, and both must allow it. For a pilot, the server-only AUTOPAY_PROVIDER_PROFILE_IDS list turns the rollout on for named provider profiles while this stays off; read both through src/lib/autopay/rollout.ts, never this flag directly. The PR that turns autopay on for everyone must also delete this flag and the list.",
  },
  "settings-redesign": {
    key: "settings-redesign",
    envVar: "NEXT_PUBLIC_FLAG_SETTINGS_REDESIGN",
    removeBy: "2027-04-01",
    description:
      "Gates the redesigned Settings index (identity, Right now, grouped rows). Off by default. Set the env var to true/1 to opt in. Absent or malformed stays off so the current Account index remains the default.",
  },
};

/**
 * Default-on flags (ia-shell, express-signup). Only an explicit "false" / "0"
 * (after trim + lowercase) rolls back to the old path.
 */
function parseDefaultOnEnv(value: string | undefined): boolean {
  const normalized = (value ?? "").trim().toLowerCase();
  return normalized !== "false" && normalized !== "0";
}

/** Opt-in rollout flags stay off unless explicitly enabled. */
function parseOptInEnv(value: string | undefined): boolean {
  const normalized = (value ?? "").trim().toLowerCase();
  return normalized === "true" || normalized === "1";
}

/**
 * Next.js inlines `process.env.NEXT_PUBLIC_*` at build time only when the
 * access is a *static literal member expression* (e.g.
 * `process.env.NEXT_PUBLIC_FLAG_IA_SHELL`). Dynamic lookup like
 * `process.env[definition.envVar]` is NOT inlined and is `undefined` in
 * client bundles. Keep `envVar` on the registry for docs/error messages only;
 * every flag must be read through a static literal below.
 */
const FLAG_READERS: Record<FeatureFlagKey, () => boolean> = {
  "ia-shell": () => parseDefaultOnEnv(process.env.NEXT_PUBLIC_FLAG_IA_SHELL),
  "vinny-celebrations": () => parseOptInEnv(process.env.NEXT_PUBLIC_FLAG_VINNY_CELEBRATIONS),
  "simplified-comms-ia": () => parseOptInEnv(process.env.NEXT_PUBLIC_FLAG_SIMPLIFIED_COMMS_IA),
  "simplified-provider-forms": () =>
    parseOptInEnv(process.env.NEXT_PUBLIC_FLAG_SIMPLIFIED_PROVIDER_FORMS),
  "needs-you-focus": () => parseOptInEnv(process.env.NEXT_PUBLIC_FLAG_NEEDS_YOU_FOCUS),
  "settings-redesign": () => parseOptInEnv(process.env.NEXT_PUBLIC_FLAG_SETTINGS_REDESIGN),
  "express-signup": () => parseDefaultOnEnv(process.env.NEXT_PUBLIC_FLAG_EXPRESS_SIGNUP),
  autopay: () => parseOptInEnv(process.env.NEXT_PUBLIC_FLAG_AUTOPAY),
};

/**
 * True unless the flag's env var is an explicit rollback (`false` / `0`).
 *
 * Unset or garbage must never deny the new shell. `false` means "use the
 * legacy nav", not "access denied".
 * (Paid entitlements in `src/lib/tier/` fail closed; do not conflate the two.)
 */
export function isFeatureFlagEnabled(key: FeatureFlagKey): boolean {
  return FLAG_READERS[key]();
}

/**
 * Focus pane + mobile sheet. Both flags must be on so a lone
 * `needs-you-focus=true` cannot render against the pre-IA inbox.
 */
export function isNeedsYouFocusEnabled(): boolean {
  return isFeatureFlagEnabled("needs-you-focus") && isFeatureFlagEnabled("simplified-comms-ia");
}
