import type { EmailPolicy } from "@/lib/channels/agentmail/outbound";
import { isReviewRequestsEnabled } from "@/lib/provider/customer-communication-policy";
import { resolveEmailPolicy } from "@/lib/provider/provider-preferences";

import {
  AGENT_CAPABILITIES,
  EMAIL_CAPABILITIES,
  type EmailToggleKeys,
} from "./capabilities";

export type ToolPolicyJson = {
  disabled?: string[];
  /** Send invoices and quotes as soon as they're made. */
  autoSendDocuments?: boolean;
};

export type ProviderToolPrefs = {
  disabledAgentCapabilities: Set<string>;
  disabledToolNames: Set<string>;
};

function parseToolPolicy(raw: unknown): ToolPolicyJson {
  if (!raw || typeof raw !== "object") return {};
  const disabled = (raw as ToolPolicyJson).disabled;
  return {
    disabled: Array.isArray(disabled)
      ? disabled.filter((id): id is string => typeof id === "string")
      : undefined,
  };
}

function readEmailToggle(
  emailPolicy: EmailPolicy,
  key: EmailToggleKeys,
  optInDefault: boolean,
): boolean {
  const value = emailPolicy[key];
  if (optInDefault) return value === true;
  return value !== false;
}

export function isAgentCapabilityEnabled(
  capabilityId: string,
  toolPolicy: unknown,
): boolean {
  const { disabled = [] } = parseToolPolicy(toolPolicy);
  return !disabled.includes(capabilityId);
}

export function isEmailCapabilityEnabled(
  capabilityId: string,
  channelPolicy: unknown,
): boolean {
  const def = EMAIL_CAPABILITIES.find((c) => c.id === capabilityId);
  if (!def) return true;

  const emailPolicy = resolveEmailPolicy(channelPolicy);

  if (def.reviewsKey === "enabled") {
    return isReviewRequestsEnabled(channelPolicy);
  }

  if (def.emailKey) {
    const value = emailPolicy[def.emailKey];
    if (typeof value !== "boolean") {
      return !def.optInDefault;
    }
    return readEmailToggle(emailPolicy, def.emailKey, def.optInDefault ?? false);
  }

  return true;
}

export function buildProviderToolPrefs(
  toolPolicy: unknown,
  channelPolicy: unknown,
  plan: {
    /** Lite/Pro/beta include review requests. Unknown counts as not included. */
    reviewRequests?: boolean;
    /** Autopay rollout flag on and the plan includes it. Unknown counts as off. */
    autopay?: boolean;
    /** On META_LEAD_ADS_PROVIDER_PROFILE_IDS. Unknown counts as off. */
    metaLeadAds?: boolean;
  } = {},
): ProviderToolPrefs {
  const disabledAgentCapabilities = new Set(
    parseToolPolicy(toolPolicy).disabled ?? [],
  );
  const disabledToolNames = new Set<string>();

  for (const cap of AGENT_CAPABILITIES) {
    // review_requests_agent is a hidden mirror of the review-requests
    // setting (Settings never shows it), so a stale toolPolicy entry must
    // not hide the tool while the setting says on.
    if (cap.id === "review_requests_agent") continue;
    if (disabledAgentCapabilities.has(cap.id)) {
      for (const tool of cap.tools) disabledToolNames.add(tool);
    }
  }

  // Vinny's review tool follows the one review-requests setting and the plan
  // (Village gates review requests to Lite and Pro).
  if (!isReviewRequestsEnabled(channelPolicy) || plan.reviewRequests !== true) {
    disabledToolNames.add("send_review_request");
  }

  // Autopay is behind Village's rollout flag and the Lite/Pro plan: without
  // both, Vinny has no autopay read tool and lock_standing_plan offers no card link.
  if (plan.autopay !== true) {
    for (const name of AUTOPAY_GATED_TOOL_NAMES) disabledToolNames.add(name);
  }

  // Meta lead ads shows only for the providers on Village's rollout list
  // (decision 19), so Vinny's lead form tools do too.
  if (plan.metaLeadAds !== true) {
    for (const name of META_LEAD_ADS_GATED_TOOL_NAMES) disabledToolNames.add(name);
  }

  return { disabledAgentCapabilities, disabledToolNames };
}

/**
 * Names hidden while autopay is off for this owner. "lock_standing_plan.autopay"
 * is not a tool: it selects lock_standing_plan without the card-link option.
 */
export const AUTOPAY_CARD_LINK_GATE = "lock_standing_plan.autopay";
export const AUTOPAY_GATED_TOOL_NAMES = ["get_autopay_status", AUTOPAY_CARD_LINK_GATE] as const;

/** Vinny's Meta lead ads form tools, off for anyone not on the rollout list. */
export const META_LEAD_ADS_GATED_TOOL_NAMES = [
  "get_lead_form_matches",
  "fix_lead_form_match",
  "undo_lead_form_fix",
] as const;

/** True when this owner's Vinny may talk about and offer autopay. */
export function autopayToolsEnabled(prefs: { disabledToolNames: Set<string> } | null | undefined) {
  return prefs != null && !prefs.disabledToolNames.has(AUTOPAY_CARD_LINK_GATE);
}

export function mergeAgentCapabilityToggle(
  toolPolicy: unknown,
  capabilityId: string,
  enabled: boolean,
): ToolPolicyJson {
  const current = new Set(parseToolPolicy(toolPolicy).disabled ?? []);

  if (enabled) {
    current.delete(capabilityId);
  } else {
    current.add(capabilityId);
  }

  // Keep keys this toggle doesn't manage (autoSendDocuments, cardNudgeAt).
  const rest = toolPolicy && typeof toolPolicy === "object" ? (toolPolicy as Record<string, unknown>) : {};
  return { ...rest, disabled: [...current].sort() };
}

export function disabledToolMessage(toolName: string): string {
  const cap = AGENT_CAPABILITIES.find((c) => c.tools.includes(toolName));
  const label = cap?.id.replace(/_/g, " ") ?? toolName.replace(/_/g, " ");
  return `This capability (${label}) is turned off in Village Settings. Turn it on in Settings if you want Village to do this.`;
}
