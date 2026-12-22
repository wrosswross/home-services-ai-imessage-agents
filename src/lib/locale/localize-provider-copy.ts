import { truncateAtWord } from "@/lib/locale/truncate-at-word";
import type { SupportedLanguage } from "@/lib/locale/types";

export type ProviderCopyKey =
  | "notify_quote_requested"
  | "notify_callback_requested"
  | "notify_availability_requested"
  | "notify_storefront_message"
  | "notify_storefront_booking"
  | "notify_storefront_quote_visit"
  | "notify_instant_quote_time_pick"
  | "notify_instant_quote_hold_change"
  | "free_reply_footer_count"
  | "free_reply_footer_last"
  | "free_reply_footer_over_cap"
  | "relay_which_customer"
  | "relay_which_thread"
  | "relay_confirm_one_customer"
  | "relay_confirm_two_customers"
  | "relay_send_preview"
  | "relay_send_confirm"
  | "relay_confirmed_sent"
  | "return_to_active_hint"
  | "agent_still_working"
  | "agent_holding"
  | "agent_guard_fallback"
  | "document_preview_send_question"
  | "inbox_needs_you";

type CopyVars = Record<string, string | number>;

const COPY: Record<ProviderCopyKey, Record<SupportedLanguage, string>> = {
  notify_quote_requested: {
    en: "{name} asked for a quote{detail}. Check Inbox → Needs You.",
    es: "{name} pidió una cotización{detail}. Revisa Bandeja → Te necesitan.",
    uk: "{name} просить кошторис{detail}. Перевір Вхідні → Потрібен ти.",
  },
  notify_callback_requested: {
    en: "Callback requested from {name}{detail}. Check Inbox → Needs You.",
    es: "Solicitud de llamada de {name}{detail}. Revisa Bandeja → Te necesitan.",
    uk: "Запит на дзвінок від {name}{detail}. Перевір Вхідні → Потрібен ти.",
  },
  notify_availability_requested: {
    en: "{name} asked about availability{detail}. Check Inbox → Needs You.",
    es: "{name} preguntó por disponibilidad{detail}. Revisa Bandeja → Te necesitan.",
    uk: "{name} запитав про доступність{detail}. Перевір Вхідні → Потрібен ти.",
  },
  notify_storefront_message: {
    en: "{name} {detail} via your storefront.\nPhone: {phone}{email}{note}{photos}\nCheck Inbox → Needs You.",
    es: "{name} {detail} desde tu página.\nTel: {phone}{email}{note}{photos}\nRevisa Bandeja → Te necesitan.",
    uk: "{name} {detail} через твою сторінку.\nТел: {phone}{email}{note}{photos}\nПеревір Вхідні → Потрібен ти.",
  },
  notify_storefront_booking: {
    en: "{name} booked {service} for {date} via your storefront.\nPhone: {phone}{email}{note}{photos}\nCheck Inbox → Needs You.",
    es: "{name} reservó {service} para {date} desde tu página.\nTel: {phone}{email}{note}{photos}\nRevisa Bandeja → Te necesitan.",
    uk: "{name} забронював {service} на {date} через твою сторінку.\nТел: {phone}{email}{note}{photos}\nПеревір Вхідні → Потрібен ти.",
  },
  notify_instant_quote_time_pick: {
    en: "{name} asked for {time} for their quote{estimate}. Reply to confirm and I'll put it on the calendar.",
    es: "{name} pidió el {time} para su cotización{estimate}. Responde para confirmar y lo pongo en el calendario.",
    uk: "{name} обрав(ла) час: {time}, для своєї оцінки{estimate}. Відповідай, щоб підтвердити, і я додам це в календар.",
  },
  notify_instant_quote_hold_change: {
    en: "{name} already has {held} held for their quote and now asked for {time} instead. Nothing new is on the calendar. Reply to move it to {time}, or to keep {held}.",
    es: "{name} ya tiene el {held} reservado para su cotización y ahora pidió el {time}. No se agregó nada al calendario. Responde para moverlo al {time} o para mantener el {held}.",
    uk: "{name} вже має бронь на {held} для своєї оцінки, а тепер просить {time}. Нічого нового в календарі немає. Відповідай, щоб перенести на {time} або залишити {held}.",
  },
  notify_storefront_quote_visit: {
    en: "{name} requested a quote for {service} via your storefront.\nPreferred start: {date}\nPhone: {phone}{email}{note}{photos}\nCheck Inbox → Needs You.",
    es: "{name} pidió una cotización para {service} desde tu página.\nInicio preferido: {date}\nTel: {phone}{email}{note}{photos}\nRevisa Bandeja → Te necesitan.",
    uk: "{name} просить кошторис для {service} через твою сторінку.\nБажаний початок: {date}\nТел: {phone}{email}{note}{photos}\nПеревір Вхідні → Потрібен ти.",
  },
  free_reply_footer_count: {
    en: "That's {used} of your {cap} free agent replies this month.",
    es: "Llevas {used} de tus {cap} respuestas gratis del agente este mes.",
    uk: "Це {used} з {cap} безкоштовних відповідей агента цього місяця.",
  },
  free_reply_footer_last: {
    en: "That was your last free agent reply this month. Lite answers every lead.",
    es: "Esa fue tu última respuesta gratis del agente este mes. Lite responde a todos tus clientes.",
    uk: "Це була твоя остання безкоштовна відповідь агента цього місяця. Lite відповідає кожному клієнту.",
  },
  free_reply_footer_over_cap: {
    en: "You've used your {cap} free agent replies this month, so I didn't text {name} back. Lite answers every lead.",
    es: "Ya usaste tus {cap} respuestas gratis del agente este mes, así que no le escribí a {name}. Lite responde a todos tus clientes.",
    uk: "Ти вже використав(ла) {cap} безкоштовних відповідей агента цього місяця, тому я не написав {name}. Lite відповідає кожному клієнту.",
  },
  relay_which_customer: {
    en: "Which customer should I message? Say their name.",
    es: "¿A qué cliente le escribo? Dime su nombre.",
    uk: "Якому клієнту написати? Назви ім'я.",
  },
  relay_which_thread: {
    en: "Which customer thread do you mean?",
    es: "¿De qué cliente hablas?",
    uk: "Про якого клієнта йдеться?",
  },
  relay_confirm_one_customer: {
    en: "Do you mean {name}? Say their name to confirm before I send anything.",
    es: "¿Te refieres a {name}? Di su nombre para confirmar antes de enviar.",
    uk: "Маєш на увазі {name}? Підтверди ім'я, перш ніж я щось надішлю.",
  },
  relay_confirm_two_customers: {
    en: "Which customer — {options}? Say their name so I don't message the wrong person.",
    es: "¿Qué cliente — {options}? Di su nombre para no equivocarme.",
    uk: "Який клієнт — {options}? Назви ім'я, щоб я не написав не тому.",
  },
  relay_send_preview: {
    en: "I'll tell {name} via {channel}: \"{message}\"",
    es: "Le diré a {name} por {channel}: \"{message}\"",
    uk: "Напишу {name} через {channel}: \"{message}\"",
  },
  relay_send_confirm: {
    en: "Send it?",
    es: "¿Lo envío?",
    uk: "Надіслати?",
  },
  relay_confirmed_sent: {
    en: "Message sent to {name} via {channel}.",
    es: "Mensaje enviado a {name} por {channel}.",
    uk: "Повідомлення надіслано {name} через {channel}.",
  },
  return_to_active_hint: {
    en:
      "Back to {name}{summary}. That Needs You thread is still open. Mention it in your reply so the provider can pick up where they left off.",
    es:
      "Volviendo a {name}{summary}. Ese hilo de Te necesitan sigue abierto. Menciónalo en tu respuesta para retomarlo.",
    uk:
      "Повертаємось до {name}{summary}. Той запит у «Потрібен ти» ще відкритий. Згадай про це у відповіді провайдеру.",
  },
  // The one line a long turn may send before its reply.
  agent_holding: {
    en: "On it.",
    es: "En eso.",
    uk: "Вже займаюсь.",
  },
  // When a reply was nothing but internal wording.
  agent_guard_fallback: {
    en: "Sorry, I hit a snag putting that into words. Can you ask me again?",
    es: "Perdón, tuve un problema al escribir eso. ¿Me lo puedes pedir otra vez?",
    uk: "Вибач, не вийшло це сформулювати. Можеш запитати ще раз?",
  },
  agent_still_working: {
    en: "Still working on that. Try again in a moment.",
    es: "Sigo en eso. Intenta de nuevo en un momento.",
    uk: "Ще працюю над цим. Спробуй ще раз за хвилину.",
  },
  // Asked with a draft quote/invoice Link when the agent wrote no reply text.
  document_preview_send_question: {
    en: "Want any changes, or should I send it?",
    es: "¿Quieres algún cambio, o la envío?",
    uk: "Щось змінити, чи надіслати?",
  },
  inbox_needs_you: {
    en: "Check Inbox → Needs You.",
    es: "Revisa Bandeja → Te necesitan.",
    uk: "Перевір Вхідні → Потрібен ти.",
  },
};

function interpolate(template: string, vars: CopyVars): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const value = vars[key];
    return value === undefined || value === null ? "" : String(value);
  });
}

export function localizeProviderCopy(
  key: ProviderCopyKey,
  language: SupportedLanguage,
  vars: CopyVars = {},
): string {
  const template = COPY[key][language] ?? COPY[key].en;
  return interpolate(template, vars);
}

export function localizeChannelName(
  channel: "sms" | "email",
  language: SupportedLanguage,
): string {
  if (language === "es") {
    return channel === "email" ? "correo" : "SMS";
  }
  if (language === "uk") {
    return channel === "email" ? "електронну пошту" : "SMS";
  }
  return channel;
}

export function formatNotifyDetail(detail: string, language: SupportedLanguage): string {
  if (!detail) return "";
  if (language === "es") return `: ${detail}`;
  if (language === "uk") return `: ${detail}`;
  return `: ${detail}`;
}

/**
 * Optional email line for storefront provider SMS. Returns "" when missing so
 * templates never leave a blank "Email:" row.
 */
export function formatNotifyEmail(
  email: string | null | undefined,
  language: SupportedLanguage,
): string {
  const trimmed = email?.trim();
  if (!trimmed) return "";
  if (language === "es") return `\nCorreo: ${trimmed}`;
  if (language === "uk") return `\nEmail: ${trimmed}`;
  return `\nEmail: ${trimmed}`;
}

// Caps only the customer's free-text note, so one long message cannot push
// the rest of the owner's alert (phone, address, map link) out of view.
export const DEFAULT_NOTE_MAX_CHARS = 240;

/**
 * Optional customer-note line for storefront provider SMS. Truncates at a
 * word boundary and returns "" when missing so templates never leave a blank row.
 */
export function formatNotifyNote(
  note: string | null | undefined,
  language: SupportedLanguage,
  maxChars: number = DEFAULT_NOTE_MAX_CHARS,
): string {
  const trimmed = note?.trim();
  if (!trimmed) return "";
  const truncated = truncateAtWord(trimmed, maxChars);
  if (language === "es") return `\nNota: ${truncated}`;
  if (language === "uk") return `\nНотатка: ${truncated}`;
  return `\nNote: ${truncated}`;
}

/**
 * Optional photos count line for storefront provider SMS. Returns "" when
 * count is 0 so templates never leave a blank "Photos:" row.
 */
export function formatNotifyPhotos(
  count: number,
  language: SupportedLanguage,
): string {
  if (!Number.isFinite(count) || count <= 0) return "";
  const n = Math.floor(count);
  if (language === "es") return `\nFotos: ${n} adjuntas`;
  if (language === "uk") return `\nФото: ${n} додано`;
  return `\nPhotos: ${n} attached`;
}

/**
 * Headline detail phrase for storefront message/lead SMS (fills `{detail}`).
 * Prefer "requested a quote for …" when the body looks like a quote request
 * (service + customer blurb); otherwise "reached out about …".
 */
export function formatStorefrontLeadDetail(
  opts: { service: string; requestedQuote: boolean },
  language: SupportedLanguage,
): string {
  const service = opts.service.trim() || "a service";
  if (opts.requestedQuote) {
    if (language === "es") return `pidió una cotización para ${service}`;
    if (language === "uk") return `просить кошторис для ${service}`;
    return `requested a quote for ${service}`;
  }
  if (/^general inquiry$/i.test(service)) {
    if (language === "es") return "escribió";
    if (language === "uk") return "написав";
    return "reached out";
  }
  if (language === "es") return `escribió sobre ${service}`;
  if (language === "uk") return `написав щодо ${service}`;
  return `reached out about ${service}`;
}
