// Renders the owner's new-lead text from structured lead fields and the
// owner's lead alert prefs. Pure: callers resolve the map link, prefs, and
// language first. Two formats:
//
//   full (default):
//     New lead: house wash, 2 stories. Sarah M. (404) 555-0142. 742 Ponce de
//     Leon Ave NE, Atlanta. From Instagram ad (spring-house-wash). I'm texting
//     Sarah a $450 to $585 estimate and your next open times.
//     Map: https://.../m/abc
//
//   one_line:
//     New lead: house wash, 2 stories · Sarah M. · (404) 555-0142 · Atlanta
//
// Length: there is no overall cap. Every variable field is bounded (service
// 120, address 200, campaign 40, note 240 at a word boundary), so a full card
// stays a few hundred characters and nothing is cut mid-word.

import { fillLeadAlertCopy, LEAD_ALERT_COPY } from "@/lib/lead-alerts/lead-alert-copy";
import type { LeadAlertPrefs } from "@/lib/lead-alerts/lead-alert-prefs";
import type { LeadAddress, LeadSource } from "@/lib/lead-alerts/lead-details";
import { DEFAULT_NOTE_MAX_CHARS } from "@/lib/locale/localize-provider-copy";
import { truncateAtWord } from "@/lib/locale/truncate-at-word";
import type { SupportedLanguage } from "@/lib/locale/types";

const CAMPAIGN_MAX = 40;
const ONE_LINE_SEPARATOR = " · ";

export type LeadAlertInput = {
  language: SupportedLanguage;
  prefs: LeadAlertPrefs;
  customerName: string;
  /** Display-formatted phone, e.g. "(404) 555-0142". */
  phoneDisplay: string;
  email?: string | null;
  /** Headline, e.g. "house wash, 2 stories". Null renders "New lead." */
  service: string | null;
  address?: LeadAddress | null;
  source?: LeadSource | null;
  /** Estimate as the customer saw it, e.g. "$450 to $585". */
  estimate?: string | null;
  /**
   * True when the customer text-back was queued: the estimate, or with no
   * estimate, a "we got your request" text.
   */
  estimateTexted?: boolean;
  /**
   * False when the customer did not agree to texts, so the card can say why
   * the estimate was not sent. Other reasons (a plan's reply cap) are left
   * to the footer.
   */
  customerConsented?: boolean;
  /**
   * Set when Vinny held back the first text by the business's texting-box
   * setting (Meta lead ads): the card says why and asks the owner to call.
   */
  textingHeld?: "not_ticked" | "no_box" | "box_unknown" | null;
  /**
   * The lead's sheet in Village. When the owner hides contact details, a held
   * lead's line asks them to call from the sheet (where Call is), so the ask
   * can be acted on without a number in the text.
   */
  leadUrl?: string | null;
  timing?: string | null;
  preferredTime?: string | null;
  note?: string | null;
  photoCount?: number;
  /** Short map link (never a raw maps.google.com URL). */
  mapUrl?: string | null;
  /**
   * Optional trailing block appended on its own line after everything else
   * (e.g. a plan notice). Kept out of the format logic so callers can add it
   * without touching the card.
   */
  footer?: string;
};

/** "Sarah Mitchell" -> "Sarah M."; single names stay as they are. */
export function shortCustomerName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return parts[0] ?? name.trim();
  const lastInitial = parts[parts.length - 1]!.charAt(0).toUpperCase();
  return /\p{L}/u.test(lastInitial) ? `${parts[0]} ${lastInitial}.` : parts[0]!;
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name.trim();
}

const sentence = (text: string): string => text.replace(/[.\s]+$/, "");

const lowerFirst = (text: string): string =>
  text.length > 1 && /^[A-Z][a-z]/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text;

/** "742 Ponce de Leon Ave NE, Atlanta" for the card; null when nothing usable. */
export function formatCardAddress(address: LeadAddress | null | undefined): {
  street: string | null;
  area: string | null;
} {
  if (!address) return { street: null, area: null };
  if (address.line1) {
    const street = [address.line1, address.city].filter(Boolean).join(", ");
    return { street, area: null };
  }
  const cityState = [address.city, address.state].filter(Boolean).join(", ");
  const area = [cityState, address.zip].filter(Boolean).join(" ").trim();
  return { street: null, area: area || null };
}

/** Town for the one-line format: city, else ZIP. */
export function formatTown(address: LeadAddress | null | undefined): string | null {
  return address?.city ?? address?.zip ?? null;
}

/** Text to search in Maps for this lead, or null when there is no address at all. */
export function mapQueryForAddress(address: LeadAddress | null | undefined): string | null {
  if (!address) return null;
  const tail = [address.state, address.zip].filter(Boolean).join(" ");
  const query = [address.line1, address.city, tail].filter(Boolean).join(", ");
  return query.trim() || null;
}

function renderOneLine(input: LeadAlertInput): string {
  const copy = LEAD_ALERT_COPY[input.language] ?? LEAD_ALERT_COPY.en;
  const head = input.service
    ? sentence(fillLeadAlertCopy(copy.newLeadWithService, { service: input.service }))
    : sentence(copy.newLead);
  const parts = [head];
  if (input.prefs.contact) {
    parts.push(shortCustomerName(input.customerName), input.phoneDisplay);
  }
  if (input.prefs.address) {
    const town = formatTown(input.address);
    if (town) parts.push(town);
  }
  return parts.join(ONE_LINE_SEPARATOR);
}

function renderFull(input: LeadAlertInput): string {
  const copy = LEAD_ALERT_COPY[input.language] ?? LEAD_ALERT_COPY.en;
  const sentences: string[] = [];

  sentences.push(
    input.service
      ? fillLeadAlertCopy(copy.newLeadWithService, { service: sentence(input.service) })
      : copy.newLead,
  );

  if (input.prefs.contact) {
    const email = input.email?.trim();
    const who = `${shortCustomerName(input.customerName)} ${input.phoneDisplay}`;
    sentences.push(`${email ? `${who}, ${email}` : who}.`);
  }

  if (input.prefs.address) {
    const { street, area } = formatCardAddress(input.address);
    if (street) sentences.push(`${sentence(street)}.`);
    else if (area) sentences.push(fillLeadAlertCopy(copy.area, { area }));
  }

  if (input.prefs.source && input.source) {
    if (input.source.kind === "direct") {
      sentences.push(copy.sourceDirect);
    } else if (input.source.campaign) {
      sentences.push(
        fillLeadAlertCopy(copy.sourceWithCampaign, {
          label: input.source.label,
          campaign: truncateAtWord(input.source.campaign, CAMPAIGN_MAX),
        }),
      );
    } else {
      sentences.push(fillLeadAlertCopy(copy.source, { label: input.source.label }));
    }
  }

  if (input.preferredTime) {
    sentences.push(fillLeadAlertCopy(copy.preferredTime, { time: input.preferredTime }));
  } else if (input.timing) {
    sentences.push(fillLeadAlertCopy(copy.timing, { timing: sentence(lowerFirst(input.timing)) }));
  }

  if (input.estimate) {
    if (input.estimateTexted) {
      sentences.push(
        input.prefs.contact
          ? fillLeadAlertCopy(copy.textingNamed, {
              name: firstName(input.customerName),
              estimate: input.estimate,
            })
          : fillLeadAlertCopy(copy.textingAnon, { estimate: input.estimate }),
      );
    } else {
      const template =
        input.customerConsented === false ? copy.estimateNotTextedNoConsent : copy.estimateNotTexted;
      sentences.push(fillLeadAlertCopy(template, { estimate: input.estimate }));
    }
  } else if (input.estimateTexted) {
    sentences.push(
      input.prefs.contact
        ? fillLeadAlertCopy(copy.textingRequestNamed, { name: firstName(input.customerName) })
        : copy.textingRequestAnon,
    );
  } else if (input.textingHeld) {
    const named = input.prefs.contact;
    const linked = !named && Boolean(input.leadUrl);
    const template = linked
      ? {
          not_ticked: copy.heldNotTickedLink,
          no_box: copy.heldNoBoxLink,
          box_unknown: copy.heldBoxUnknownLink,
        }[input.textingHeld]
      : {
          not_ticked: named ? copy.heldNotTickedNamed : copy.heldNotTickedAnon,
          no_box: named ? copy.heldNoBoxNamed : copy.heldNoBoxAnon,
          // Village couldn't read the form's checkboxes: never guess toward texting.
          box_unknown: named ? copy.heldBoxUnknownNamed : copy.heldBoxUnknownAnon,
        }[input.textingHeld];
    sentences.push(
      fillLeadAlertCopy(template, {
        name: firstName(input.customerName),
        url: input.leadUrl ?? "",
      }),
    );
  }

  const photoCount = Math.max(0, Math.floor(input.photoCount ?? 0));
  if (photoCount === 1) sentences.push(copy.photosOne);
  if (photoCount > 1) sentences.push(fillLeadAlertCopy(copy.photosMany, { count: photoCount }));

  const lines = [sentences.join(" ")];
  const note = input.note?.trim();
  if (note) {
    lines.push(fillLeadAlertCopy(copy.note, { note: truncateAtWord(note, DEFAULT_NOTE_MAX_CHARS) }));
  }
  if (input.prefs.mapLink && input.mapUrl) {
    lines.push(fillLeadAlertCopy(copy.map, { url: input.mapUrl }));
  }
  return lines.join("\n");
}

/** The owner's new-lead text in their chosen format, plus an optional footer. */
export function renderLeadAlert(input: LeadAlertInput): string {
  const body = input.prefs.format === "one_line" ? renderOneLine(input) : renderFull(input);
  const footer = input.footer?.trim();
  return footer ? `${body}\n${footer}` : body;
}
