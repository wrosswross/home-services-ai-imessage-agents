// Fixed phrases for the owner's new-lead text, per provider language. Service
// and source labels arrive in English from the village app (the lead text has
// always been English for the owner), so only the frame is localized.
// No em dashes: owner-facing copy uses commas, parentheses, or periods.

import type { SupportedLanguage } from "@/lib/locale/types";

export type LeadAlertCopy = {
  newLead: string;
  newLeadWithService: string;
  source: string;
  sourceWithCampaign: string;
  sourceDirect: string;
  area: string;
  timing: string;
  preferredTime: string;
  textingNamed: string;
  textingAnon: string;
  /** No estimate: the customer was told the request came in. */
  textingRequestNamed: string;
  textingRequestAnon: string;
  estimateNotTexted: string;
  estimateNotTextedNoConsent: string;
  /** Meta lead ads, "Only people who tick the texting box": Vinny didn't text, the owner calls. */
  heldNotTickedNamed: string;
  heldNotTickedAnon: string;
  heldNoBoxNamed: string;
  heldNoBoxAnon: string;
  heldBoxUnknownNamed: string;
  heldBoxUnknownAnon: string;
  /** Contact details hidden: the same reasons, with the lead's link to call from. */
  heldNotTickedLink: string;
  heldNoBoxLink: string;
  heldBoxUnknownLink: string;
  note: string;
  photosOne: string;
  photosMany: string;
  map: string;
};

export const LEAD_ALERT_COPY: Record<SupportedLanguage, LeadAlertCopy> = {
  en: {
    newLead: "New lead.",
    newLeadWithService: "New lead: {service}.",
    source: "From {label}.",
    sourceWithCampaign: "From {label} ({campaign}).",
    sourceDirect: "Came in direct (no ad or search).",
    area: "Area: {area}.",
    timing: "Timing: {timing}.",
    preferredTime: "Asked for {time}.",
    textingNamed: "I'm texting {name} a {estimate} estimate and your next open times.",
    textingAnon: "I'm texting the customer a {estimate} estimate and your next open times.",
    textingRequestNamed: "I'm texting {name} that you got their request.",
    textingRequestAnon: "I'm texting the customer that you got their request.",
    estimateNotTexted: "Estimate shown: {estimate} (not texted).",
    estimateNotTextedNoConsent: "Estimate shown: {estimate} (not texted, no consent to texts).",
    heldNotTickedNamed:
      "{name} didn't tick the texting box, so I didn't text them. Give them a call when you can.",
    heldNotTickedAnon:
      "They didn't tick the texting box, so I didn't text them. Give them a call when you can.",
    heldNoBoxNamed:
      "This form has no texting box, so I didn't text {name}. Give them a call when you can.",
    heldNoBoxAnon:
      "This form has no texting box, so I didn't text them. Give them a call when you can.",
    heldBoxUnknownNamed:
      "I couldn't check this form's texting box, so I didn't text {name}. Give them a call when you can.",
    heldBoxUnknownAnon:
      "I couldn't check this form's texting box, so I didn't text them. Give them a call when you can.",
    heldNotTickedLink:
      "They didn't tick the texting box, so I didn't text them. Call them from the lead: {url}",
    heldNoBoxLink:
      "This form has no texting box, so I didn't text them. Call them from the lead: {url}",
    heldBoxUnknownLink:
      "I couldn't check this form's texting box, so I didn't text them. Call them from the lead: {url}",
    note: 'Note: "{note}"',
    photosOne: "1 photo attached.",
    photosMany: "{count} photos attached.",
    map: "Map: {url}",
  },
  es: {
    newLead: "Nueva solicitud.",
    newLeadWithService: "Nueva solicitud: {service}.",
    source: "Origen: {label}.",
    sourceWithCampaign: "Origen: {label} ({campaign}).",
    sourceDirect: "Origen: directo (sin anuncio ni búsqueda).",
    area: "Zona: {area}.",
    timing: "Cuándo: {timing}.",
    preferredTime: "Pidió {time}.",
    textingNamed:
      "Le estoy enviando a {name} un estimado de {estimate} y tus próximos horarios libres.",
    textingAnon:
      "Le estoy enviando al cliente un estimado de {estimate} y tus próximos horarios libres.",
    textingRequestNamed: "Le estoy avisando a {name} que recibiste su solicitud.",
    textingRequestAnon: "Le estoy avisando al cliente que recibiste su solicitud.",
    estimateNotTexted: "Estimado mostrado: {estimate} (sin enviar).",
    estimateNotTextedNoConsent: "Estimado mostrado: {estimate} (sin enviar, no aceptó mensajes).",
    heldNotTickedNamed:
      "{name} no marcó la casilla de mensajes, así que no le escribí. Llámale cuando puedas.",
    heldNotTickedAnon:
      "No marcó la casilla de mensajes, así que no le escribí. Llámale cuando puedas.",
    heldNoBoxNamed:
      "Este formulario no tiene casilla de mensajes, así que no le escribí a {name}. Llámale cuando puedas.",
    heldNoBoxAnon:
      "Este formulario no tiene casilla de mensajes, así que no le escribí. Llámale cuando puedas.",
    heldBoxUnknownNamed:
      "No pude revisar la casilla de mensajes de este formulario, así que no le escribí a {name}. Llámale cuando puedas.",
    heldBoxUnknownAnon:
      "No pude revisar la casilla de mensajes de este formulario, así que no le escribí. Llámale cuando puedas.",
    heldNotTickedLink:
      "No marcó la casilla de mensajes, así que no le escribí. Llámale desde la solicitud: {url}",
    heldNoBoxLink:
      "Este formulario no tiene casilla de mensajes, así que no le escribí. Llámale desde la solicitud: {url}",
    heldBoxUnknownLink:
      "No pude revisar la casilla de mensajes de este formulario, así que no le escribí. Llámale desde la solicitud: {url}",
    note: 'Nota: "{note}"',
    photosOne: "1 foto adjunta.",
    photosMany: "{count} fotos adjuntas.",
    map: "Mapa: {url}",
  },
  uk: {
    newLead: "Нова заявка.",
    newLeadWithService: "Нова заявка: {service}.",
    source: "Джерело: {label}.",
    sourceWithCampaign: "Джерело: {label} ({campaign}).",
    sourceDirect: "Джерело: напряму (без реклами чи пошуку).",
    area: "Район: {area}.",
    timing: "Коли: {timing}.",
    preferredTime: "Просить {time}.",
    textingNamed: "Надсилаю {name} оцінку {estimate} і твої найближчі вільні години.",
    textingAnon: "Надсилаю клієнту оцінку {estimate} і твої найближчі вільні години.",
    textingRequestNamed: "Пишу {name}, що заявку отримано.",
    textingRequestAnon: "Пишу клієнту, що заявку отримано.",
    estimateNotTexted: "Показана оцінка: {estimate} (не надіслано).",
    estimateNotTextedNoConsent: "Показана оцінка: {estimate} (не надіслано, немає згоди на SMS).",
    heldNotTickedNamed:
      "{name}: позначку про SMS не поставлено, тож я не пишу. Зателефонуй, коли зможеш.",
    heldNotTickedAnon:
      "Позначку про SMS не поставлено, тож я не пишу клієнту. Зателефонуй, коли зможеш.",
    heldNoBoxNamed:
      "{name}: у цій формі немає позначки про SMS, тож я не пишу. Зателефонуй, коли зможеш.",
    heldNoBoxAnon:
      "У цій формі немає позначки про SMS, тож я не пишу клієнту. Зателефонуй, коли зможеш.",
    heldBoxUnknownNamed:
      "{name}: не вдалося перевірити позначку про SMS у цій формі, тож я не пишу. Зателефонуй, коли зможеш.",
    heldBoxUnknownAnon:
      "Не вдалося перевірити позначку про SMS у цій формі, тож я не пишу клієнту. Зателефонуй, коли зможеш.",
    heldNotTickedLink:
      "Позначку про SMS не поставлено, тож я не пишу клієнту. Зателефонуй із заявки: {url}",
    heldNoBoxLink:
      "У цій формі немає позначки про SMS, тож я не пишу клієнту. Зателефонуй із заявки: {url}",
    heldBoxUnknownLink:
      "Не вдалося перевірити позначку про SMS у цій формі, тож я не пишу клієнту. Зателефонуй із заявки: {url}",
    note: 'Нотатка: "{note}"',
    photosOne: "1 фото додано.",
    photosMany: "Фото додано: {count}.",
    map: "Мапа: {url}",
  },
};

/** Fill `{key}` slots; missing values become empty strings. */
export function fillLeadAlertCopy(
  template: string,
  vars: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) =>
    vars[key] === undefined ? "" : String(vars[key]),
  );
}
