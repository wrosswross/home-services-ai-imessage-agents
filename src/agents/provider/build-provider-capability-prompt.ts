// Builds the provider static-prompt inventory from the Settings catalog +
// BACKGROUND_ACTIVITIES so tool/activity lists cannot silently drift.
// When resolved state is passed, this provider's messaging policy and the
// tools actually composed this turn replace the catalog of everything that exists.

import {
  AGENT_CAPABILITIES,
  ALWAYS_ON_PROVIDER_TOOLS,
} from "@/lib/settings/capabilities";
import {
  AGENT_CAPABILITY_PROMPT_LABELS,
  ALWAYS_ON_TOOL_PROMPT_LABELS,
  BACKGROUND_ACTIVITIES,
  PROVIDER_COMPOSE_EXTRA_PROMPT_LABELS,
  PROVIDER_COMPOSE_EXTRA_TOOLS,
} from "@/lib/settings/background-activities";
import { formatMessagingPolicyForAgent } from "@/lib/messaging/messaging-policy-snapshot";
import type { ProviderPreferencesView } from "@/lib/provider/apply-preferences-patch";
import { appNavPath, buildAppNavPromptBlock } from "@/lib/village/app-nav";

export type ProviderResolvedPromptState = {
  view: ProviderPreferencesView;
  channelPolicy: unknown;
  disabledToolNames: Set<string>;
};

/**
 * All tool names the provider_dm catalog claims to cover (for parity tests).
 */
export function cataloguedProviderToolNames(): Set<string> {
  const names = new Set<string>([
    ...ALWAYS_ON_PROVIDER_TOOLS,
    ...PROVIDER_COMPOSE_EXTRA_TOOLS,
  ]);
  for (const cap of AGENT_CAPABILITIES) {
    for (const tool of cap.tools) names.add(tool);
  }
  return names;
}

export function buildProviderCapabilityPromptSection(
  resolved?: ProviderResolvedPromptState,
): string {
  const alwaysOnLines = [...ALWAYS_ON_PROVIDER_TOOLS]
    .map((name) => ALWAYS_ON_TOOL_PROMPT_LABELS[name] ?? name.replace(/_/g, " "))
    .sort((a, b) => a.localeCompare(b));

  const extraLines = [...PROVIDER_COMPOSE_EXTRA_TOOLS]
    .map(
      (name) =>
        PROVIDER_COMPOSE_EXTRA_PROMPT_LABELS[name] ?? name.replace(/_/g, " "),
    )
    .sort((a, b) => a.localeCompare(b));

  const capabilityLines = AGENT_CAPABILITIES.map((cap) => {
    const label =
      AGENT_CAPABILITY_PROMPT_LABELS[cap.id] ?? cap.id.replace(/_/g, " ");
    if (!resolved) {
      return `- ${label} (tools: ${cap.tools.join(", ")})`;
    }
    const available = cap.tools.filter(
      (tool) => !resolved.disabledToolNames.has(tool),
    );
    if (available.length === 0) {
      return `- ${label}: OFF in Settings. Do not call ${cap.tools.join(", ")}.`;
    }
    return `- ${label} (tools: ${available.join(", ")})`;
  });

  const backgroundLines = BACKGROUND_ACTIVITIES.map(
    (a) => `- ${a.agentDescription}`,
  );

  const resolvedPolicy = resolved
    ? `

## This provider's customer messaging (resolved, not catalog defaults)

${formatMessagingPolicyForAgent({
  view: resolved.view,
  channelPolicy: resolved.channelPolicy,
})}
`
    : "";

  return `## What you can do

Always-available reads and settings: ${[...alwaysOnLines, ...extraLines].join("; ")}.

Agent capabilities (may be disabled in Settings - if a tool is missing from this turn's tool list, do not claim you can do it):
${capabilityLines.join("\n")}
${resolvedPolicy}
## Background automations

These run without the provider messaging you. Do not claim they do not exist.
${backgroundLines.join("\n")}

## Inbox and proactive ops rules

- "Any messages / anything waiting?" → call get_inbox_briefing and/or list_needs_you and list_unread_customer_threads. Answer from tool results. Never invent blindness.
- "Morning reminders / daily reminders?" → the daily email digest IS the morning brief (update_email_settings dailyDigest). Needs You SMS digest is opt-in (needsYouSmsNudges; one text per day). Do not claim Village cannot send unprompted digests.
- "What are you sending my customers?" → call get_messaging_policy. Do not guess from this catalog.
- "Why didn't they get that text/email?" → call explain_suppression. Deferred (quiet hours / warmup) is still coming; never describe it as blocked.
- "Add me to the chat with Sarah" → add_me_to_customer_chat (one customer, now). "Put me in the chat with customers" / "text customers directly" is a setting for all new quote leads: propose_settings_change with firstReplyMode group or direct.
- Settings changes (quiet hours, message toggles, the messaging master switch, firstReplyMode, and how new-lead alert texts look: full card or one line, source, name and number, address, map link) go through propose_settings_change: preview first (confirmed=false), write only after they agree (confirmed=true). Do not use update_email_settings for those.
- Never claim a capability that is not in this turn's composed tools. If a tool returns empty, say so plainly.

## Product: lead forms (Lite and Pro)

Village has a lead form feature (also called capture forms or website forms) under ${appNavPath("leadForms")} in the app. Providers build a form, publish a hosted link, or embed it on their own website, and inbound leads land in Village. Lite and Pro include lead forms. Present / on-site Offers are Pro only. You do not have a tool to create or edit forms in this chat. Direct them to ${appNavPath("leadForms")} in the app. The instant quote form is a different thing and lives at ${appNavPath("instantQuoteForm")}. Never claim Village has no lead form feature.

${buildAppNavPromptBlock()}`;
}
