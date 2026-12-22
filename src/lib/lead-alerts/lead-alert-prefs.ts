// Owner preferences for the new-lead text Village sends when a storefront or
// instant quote lead lands. Stored under `channelPolicy.leadAlerts` on
// comms.provider_preferences (JSON, so no migration), next to the other
// channel toggles. Everything defaults on with the full card, matching what
// the marketing pages promise.
//
// Pure (no I/O) so previews and galleries can import it; the database read
// lives in load-lead-alert-prefs.ts.

import { z } from "zod";

export type LeadAlertFormat = "full" | "one_line";

export type LeadAlertPrefs = {
  format: LeadAlertFormat;
  /** "From Instagram ad (spring-house-wash)." */
  source: boolean;
  /** Customer name and phone number (tap to call). */
  contact: boolean;
  /** Property address (tap to open in Maps). */
  address: boolean;
  /** Short Google Maps link on its own line. */
  mapLink: boolean;
};

export const DEFAULT_LEAD_ALERT_PREFS: LeadAlertPrefs = {
  format: "full",
  source: true,
  contact: true,
  address: true,
  mapLink: true,
};

export const LeadAlertPrefsPatchSchema = z
  .object({
    format: z
      .enum(["full", "one_line"])
      .optional()
      .describe('"one_line" when the owner asks for shorter alerts, "full" for the full card'),
    source: z.boolean().optional().describe("Lead source line (Google, Instagram, ad campaign)"),
    contact: z.boolean().optional().describe("Customer name and phone number"),
    address: z.boolean().optional().describe("Property address"),
    mapLink: z.boolean().optional().describe("Short Google Maps link"),
  })
  .strict();

export type LeadAlertPrefsPatch = z.infer<typeof LeadAlertPrefsPatchSchema>;

const PREF_LABELS: Record<Exclude<keyof LeadAlertPrefs, "format">, string> = {
  source: "Lead alert: lead source",
  contact: "Lead alert: customer name and number",
  address: "Lead alert: property address",
  mapLink: "Lead alert: map link",
};

const FORMAT_LABELS: Record<LeadAlertFormat, string> = {
  full: "full card",
  one_line: "one line",
};

/** Read stored lead alert prefs; unknown or missing keys fall back to defaults. */
export function resolveLeadAlertPrefs(channelPolicy: unknown): LeadAlertPrefs {
  const raw = (channelPolicy as Record<string, unknown> | null | undefined)?.leadAlerts;
  const stored = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const bool = (key: keyof LeadAlertPrefs): boolean =>
    typeof stored[key] === "boolean"
      ? (stored[key] as boolean)
      : (DEFAULT_LEAD_ALERT_PREFS[key] as boolean);
  return {
    format: stored.format === "one_line" ? "one_line" : "full",
    source: bool("source"),
    contact: bool("contact"),
    address: bool("address"),
    mapLink: bool("mapLink"),
  };
}

/** Merge a patch into channelPolicy without touching sibling policies. */
export function applyLeadAlertPrefsWrite(
  channelPolicy: Record<string, unknown>,
  patch: LeadAlertPrefsPatch,
): Record<string, unknown> {
  const next: LeadAlertPrefs = { ...resolveLeadAlertPrefs(channelPolicy) };
  if (patch.format !== undefined) next.format = patch.format;
  if (patch.source !== undefined) next.source = patch.source;
  if (patch.contact !== undefined) next.contact = patch.contact;
  if (patch.address !== undefined) next.address = patch.address;
  if (patch.mapLink !== undefined) next.mapLink = patch.mapLink;
  return { ...channelPolicy, leadAlerts: next };
}

/** From/to lines and owner-visible effects, for the propose-then-confirm preview. */
export function describeLeadAlertPrefsChange(
  current: LeadAlertPrefs,
  patch: LeadAlertPrefsPatch,
): { lines: string[]; effects: string[] } {
  const lines: string[] = [];
  const effects: string[] = [];

  if (patch.format !== undefined && patch.format !== current.format) {
    lines.push(
      `Lead alert format: ${FORMAT_LABELS[current.format]} -> ${FORMAT_LABELS[patch.format]}`,
    );
    effects.push(
      patch.format === "one_line"
        ? "New lead texts will be one short line: service, name, number, and town."
        : "New lead texts will be the full card: service, contact, address, source, estimate, and map link.",
    );
  }

  for (const key of ["source", "contact", "address", "mapLink"] as const) {
    const next = patch[key];
    if (next === undefined || next === current[key]) continue;
    lines.push(`${PREF_LABELS[key]}: ${current[key] ? "on" : "off"} -> ${next ? "on" : "off"}`);
    const what = PREF_LABELS[key].replace("Lead alert: ", "");
    effects.push(
      next
        ? `New lead texts will include the ${what}.`
        : `New lead texts will leave out the ${what}.`,
    );
  }

  if (
    patch.format === undefined &&
    current.format === "one_line" &&
    (patch.source === true || patch.mapLink === true)
  ) {
    effects.push(
      "One-line alerts stay short and skip the source and map link. Switch to the full card to see them.",
    );
  }

  return { lines, effects };
}
