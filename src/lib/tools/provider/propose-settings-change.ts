import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { describeLeadAlertPrefsChange } from "@/lib/lead-alerts/lead-alert-prefs";
import { prisma } from "@/lib/prisma";
import {
  applyProviderPreferencesPatch,
  buildPreferencesView,
  PreferencesPatchSchema,
  type PreferencesPatch,
  type ProviderPreferencesView,
} from "@/lib/provider/apply-preferences-patch";
import { ensureProviderPreferences } from "@/lib/provider/provider-preferences";
import {
  firstReplyModeEffect,
  firstReplyModeLabel,
  type FirstReplyMode,
} from "@/lib/settings/first-reply-mode";

function boolLabel(value: boolean): string {
  return value ? "on" : "off";
}

function capabilityLabel(view: ProviderPreferencesView, id: string): boolean {
  return view.capabilities.find((cap) => cap.id === id)?.enabled === true;
}

function controlEnabled(
  view: ProviderPreferencesView,
  id: keyof NonNullable<PreferencesPatch["customerCommunication"]>,
): boolean {
  const row =
    view.customerCommunication.controls.find((item) => item.id === id) ??
    view.customerCommunication.catalog.find((item) => item.id === id);
  return row?.enabled === true;
}

/**
 * Describe a patch against current Settings. Shared by preview and the
 * confirmed write so the from/to lines cannot disagree.
 */
export function describeSettingsProposal(
  view: ProviderPreferencesView,
  patch: PreferencesPatch,
  currentFirstReplyMode?: FirstReplyMode,
): { lines: string[]; effects: string[]; empty: boolean } {
  const lines: string[] = [];
  const effects: string[] = [];

  if (patch.proactiveEnabled !== undefined) {
    const from = view.proactiveEnabled;
    const to = patch.proactiveEnabled;
    if (from !== to) {
      lines.push(`Proactive customer messaging: ${boolLabel(from)} -> ${boolLabel(to)}`);
      effects.push(
        to
          ? "Village may send campaign and reminder messages again, subject to each message toggle."
          : "Village will stop campaign and reminder messages. Locked booking and legal notices still send.",
      );
    }
  }

  if (patch.quietHours) {
    const currentlyOn = view.quietHours.enabled;
    if (patch.quietHours.enabled) {
      const start =
        patch.quietHours.start ?? view.quietHours.start ?? "20:00";
      const end = patch.quietHours.end ?? view.quietHours.end ?? "08:00";
      const timezone =
        patch.quietHours.timezone ??
        view.quietHours.timezone ??
        "America/New_York";
      const from = currentlyOn
        ? `${view.quietHours.start} to ${view.quietHours.end} ${view.quietHours.timezone}`
        : "off";
      const to = `${start} to ${end} ${timezone}`;
      if (from !== to) {
        lines.push(`Quiet hours: ${from} -> ${to}`);
        effects.push(
          `Village will hold texts and emails until ${end} instead of sending during quiet hours. Deferred messages are still coming.`,
        );
      }
    } else if (currentlyOn) {
      lines.push(
        `Quiet hours: ${view.quietHours.start} to ${view.quietHours.end} ${view.quietHours.timezone} -> off`,
      );
      effects.push(
        "Village will send customer messages as soon as they are triggered, including overnight.",
      );
    }
  }

  if (patch.customerCommunication) {
    for (const [id, next] of Object.entries(patch.customerCommunication)) {
      if (typeof next !== "boolean") continue;
      const key = id as keyof NonNullable<
        PreferencesPatch["customerCommunication"]
      >;
      const from = controlEnabled(view, key);
      if (from === next) continue;
      const label =
        (view.customerCommunication.controls.find((row) => row.id === key) ??
          view.customerCommunication.catalog.find((row) => row.id === key))
          ?.label ?? id;
      lines.push(`${label}: ${boolLabel(from)} -> ${boolLabel(next)}`);
      effects.push(
        next
          ? `Customers will start receiving ${label}.`
          : `Customers will no longer receive ${label}.`,
      );
    }
  }

  if (patch.capabilities) {
    for (const toggle of patch.capabilities) {
      const from = capabilityLabel(view, toggle.id);
      if (from === toggle.enabled) continue;
      const label = toggle.id.replace(/_/g, " ");
      lines.push(`${label}: ${boolLabel(from)} -> ${boolLabel(toggle.enabled)}`);
      effects.push(
        toggle.enabled
          ? `The ${label} setting will be on.`
          : `The ${label} setting will be off.`,
      );
    }
  }

  if (patch.reviews) {
    if (
      patch.reviews.delayMinutes !== undefined &&
      patch.reviews.delayMinutes !== view.reviews.delayMinutes
    ) {
      lines.push(
        `Review delay: ${view.reviews.delayMinutes} minutes -> ${patch.reviews.delayMinutes} minutes`,
      );
      effects.push(
        `Review requests will wait ${patch.reviews.delayMinutes} minutes after payment.`,
      );
    }
    if (
      patch.reviews.autoSendAfterJob !== undefined &&
      patch.reviews.autoSendAfterJob !== view.reviews.autoSendAfterJob
    ) {
      lines.push(
        `Auto-send review after payment: ${boolLabel(view.reviews.autoSendAfterJob)} -> ${boolLabel(patch.reviews.autoSendAfterJob)}`,
      );
    }
    if (
      patch.reviews.destination !== undefined &&
      patch.reviews.destination !== view.reviews.destination
    ) {
      lines.push(
        `Review destination: ${view.reviews.destination} -> ${patch.reviews.destination}`,
      );
    }
  }

  if (
    patch.firstReplyMode &&
    currentFirstReplyMode &&
    patch.firstReplyMode !== currentFirstReplyMode
  ) {
    lines.push(
      `First text to new quote leads: ${firstReplyModeLabel(currentFirstReplyMode)} -> ${firstReplyModeLabel(patch.firstReplyMode)}`,
    );
    effects.push(firstReplyModeEffect(patch.firstReplyMode));
  }

  if (patch.leadAlerts) {
    const change = describeLeadAlertPrefsChange(view.leadAlerts, patch.leadAlerts);
    lines.push(...change.lines);
    effects.push(...change.effects);
  }

  if (patch.preferredLanguage && patch.preferredLanguage !== view.preferredLanguage) {
    lines.push(
      `Preferred language: ${view.preferredLanguage ?? "unset"} -> ${patch.preferredLanguage}`,
    );
  }

  return { lines, effects, empty: lines.length === 0 };
}

const ProposeSettingsChangeSchema = PreferencesPatchSchema.extend({
  summary: z
    .string()
    .min(1)
    .describe("One sentence of what the provider asked to change"),
  confirmed: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      "Set true ONLY after the provider confirms the preview. Defaults to false (propose only, nothing written).",
    ),
});

function stripToolEnvelope(
  input: z.infer<typeof ProposeSettingsChangeSchema>,
): PreferencesPatch {
  const { confirmed: _confirmed, summary: _summary, ...patch } = input;
  return patch;
}

export const proposeSettingsChange = createTool({
  name: "propose_settings_change",
  description:
    "Turn a provider request like 'stop texting people at night' into an explicit Settings change. " +
    "ALWAYS call with confirmed=false first: that returns what would change, from what to what, " +
    "and the customer-visible effect, and writes nothing. " +
    "Only call again with confirmed=true after the provider agrees. " +
    "Never silently write settings. Use this for quiet hours, the messaging master switch, " +
    "customer-message toggles, firstReplyMode (how the first text to a new quote lead goes out: " +
    "'put me in the chat with customers' = group, 'text customers directly' = direct), " +
    "and the owner's new-lead text (leadAlerts): " +
    "'shorter' -> format one_line, 'full card' -> format full, " +
    "'add the address' -> address true, 'no map link' -> mapLink false, " +
    "'don't show where they came from' -> source false, 'hide their number' -> contact false. " +
    "Do not use update_email_settings for those.",
  parameters: ProposeSettingsChangeSchema,
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const confirmed = input.confirmed === true;
    const patch = stripToolEnvelope(input);

    await ensureProviderPreferences(ctx.tenantId);
    const row = await prisma.providerPreferences.findUnique({
      where: { tenantId: ctx.tenantId },
      select: {
        preferredLanguage: true,
        proactiveEnabled: true,
        quietHoursStart: true,
        quietHoursEnd: true,
        quietHoursTimezone: true,
        toolPolicy: true,
        channelPolicy: true,
        firstReplyMode: true,
      },
    });
    if (!row) {
      return "No settings are on file for this account yet.";
    }

    const view = buildPreferencesView(row);
    const proposal = describeSettingsProposal(view, patch, row.firstReplyMode);

    if (proposal.empty) {
      return (
        "No settings would change. What you asked for already matches this account. " +
        "Nothing was written."
      );
    }

    const preview = [
      "Proposed settings change (nothing written yet):",
      ...proposal.lines.map((line) => `- ${line}`),
      "",
      "Customer-visible effect:",
      ...proposal.effects.map((line) => `- ${line}`),
      "",
      `Ask: ${input.summary}`,
      "Nothing has been changed. Confirm with the provider, then call this tool again with confirmed=true to apply.",
    ].join("\n");

    if (!confirmed) {
      return preview;
    }

    await applyProviderPreferencesPatch(ctx.tenantId, patch, {
      actor: "vinny",
      summary: input.summary,
    });

    return [
      "OK: Settings updated.",
      ...proposal.lines.map((line) => `- ${line}`),
      "",
      "Customer-visible effect:",
      ...proposal.effects.map((line) => `- ${line}`),
    ].join("\n");
  },
});
