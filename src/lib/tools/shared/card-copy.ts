// Text that comms writes into chat cards, in the owner's language (English,
// Spanish, Ukrainian; legacy "ru" preferences read as Ukrainian). The app
// translates its own chrome (Open, See all); everything a tool puts in a
// card comes from here so a Spanish-speaking owner never gets English cards.

import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import { localeTagForLanguage, type SupportedLanguage } from "@/lib/locale/types";

export type CardLanguage = SupportedLanguage;

type Copy = Record<CardLanguage, string>;

/** "{name}" placeholders; "{n|one|few|many|other}" picks a plural form for n. */
const COPY = {
  today: { en: "Today", es: "Hoy", uk: "Сьогодні" },
  tomorrow: { en: "Tomorrow", es: "Mañana", uk: "Завтра" },

  // This customer (4A)
  customerSince: { en: "customer since {month}", es: "cliente desde {month}", uk: "клієнт з {month}" },
  plan: { en: "Plan", es: "Plan", uk: "План" },
  noPlan: { en: "No plan", es: "Sin plan", uk: "Без плану" },
  nextVisit: { en: "Next visit", es: "Próxima visita", uk: "Наступний візит" },
  noneBooked: { en: "None booked", es: "Nada agendado", uk: "Нічого не заплановано" },
  lifetime: { en: "Lifetime", es: "Total histórico", uk: "За весь час" },
  lifetimeDone: { en: "{amount}, {done} done", es: "{amount}, {done} hechos", uk: "{amount}, виконано {done}" },
  lifetimeDoneUpcoming: {
    en: "{amount}, {done} done, {upcoming} upcoming",
    es: "{amount}, {done} hechos, {upcoming} próximos",
    uk: "{amount}, виконано {done}, заплановано {upcoming}",
  },
  balance: { en: "Balance", es: "Saldo", uk: "Баланс" },
  owes: { en: "Owes {amount}", es: "Debe {amount}", uk: "Винен {amount}" },
  nothingOwed: { en: "Nothing owed", es: "Sin saldo pendiente", uk: "Боргу немає" },
  remindLabel: { en: "Remind about {amount}", es: "Recordar {amount}", uk: "Нагадати про {amount}" },
  remindPrompt: {
    en: "Remind {name} about the {amount} they owe.",
    es: "Recuérdale a {name} los {amount} que debe.",
    uk: "Нагадай {name} про борг {amount}.",
  },
  bookNextLabel: { en: "Book their next visit", es: "Agendar su próxima visita", uk: "Записати на візит" },
  bookNextPrompt: {
    en: "Book {name}'s next visit.",
    es: "Agenda la próxima visita de {name}.",
    uk: "Запиши {name} на наступний візит.",
  },

  // Records (quotes, invoices, jobs)
  quote: { en: "Quote", es: "Cotización", uk: "Кошторис" },
  invoice: { en: "Invoice", es: "Factura", uk: "Рахунок" },
  job: { en: "Job", es: "Trabajo", uk: "Робота" },
  draft: { en: "Draft", es: "Borrador", uk: "Чернетка" },
  paid: { en: "Paid", es: "Pagada", uk: "Оплачено" },
  doneAndPaid: { en: "Done, paid", es: "Hecho, pagado", uk: "Виконано, оплачено" },
  done: { en: "Done", es: "Hecho", uk: "Виконано" },
  doneRefunded: { en: "Done, refunded", es: "Hecho, reembolsado", uk: "Виконано, повернено" },
  donePartlyRefunded: {
    en: "Done, partly refunded",
    es: "Hecho, reembolsado en parte",
    uk: "Виконано, частково повернено",
  },
  inProgress: { en: "In progress", es: "En curso", uk: "Триває" },
  requested: { en: "Requested", es: "Solicitado", uk: "Запит" },
  scheduled: { en: "Scheduled", es: "Agendado", uk: "Заплановано" },
  whatsNextLabel: { en: "What's next?", es: "¿Qué sigue?", uk: "Що далі?" },
  whatsNextPrompt: {
    en: "What's next on {name}'s job?",
    es: "¿Qué sigue con el trabajo de {name}?",
    uk: "Що далі з роботою для {name}?",
  },
  whatsNextThisPrompt: {
    en: "What's next on this job?",
    es: "¿Qué sigue con este trabajo?",
    uk: "Що далі з цією роботою?",
  },

  // Customer summary (2B)
  customersHeadline: {
    en: "{active} active, {fresh} new this month",
    es: "{active} activos, {fresh} nuevos este mes",
    uk: "Активних: {active}, нових цього місяця: {fresh}",
  },
  worthCheckIn: { en: "Worth a check-in", es: "Vale la pena contactar", uk: "Варто нагадати про себе" },
  noCheckIns: {
    en: "No one needs a check-in right now",
    es: "Nadie necesita seguimiento ahora",
    uk: "Зараз нікому не треба нагадувати",
  },
  noVisitIn: {
    en: "No visit in {n|week|week|weeks|weeks}",
    es: "Sin visita en {n|semana|semanas|semanas|semanas}",
    uk: "Без візиту {n|тиждень|тижні|тижнів|тижня}",
  },
  newFirstVisit: {
    en: "New, first visit {day}",
    es: "Nuevo, primera visita {day}",
    uk: "Новий, перший візит {day}",
  },
  draftCheckInsLabel: { en: "Draft check-ins", es: "Redactar seguimientos", uk: "Написати нагадування" },
  draftCheckInsPrompt: {
    en: "Draft a check-in text for each customer worth a check-in.",
    es: "Redacta un mensaje de seguimiento para cada cliente que lo necesite.",
    uk: "Напиши повідомлення кожному клієнту, якому варто нагадати про себе.",
  },

  // Lists
  recentInvoices: { en: "Recent invoices", es: "Facturas recientes", uk: "Останні рахунки" },
  recentQuotes: { en: "Recent quotes", es: "Cotizaciones recientes", uk: "Останні кошториси" },
  filteredInvoices: { en: "{status} invoices", es: "Facturas: {status}", uk: "Рахунки: {status}" },
  filteredQuotes: { en: "{status} quotes", es: "Cotizaciones: {status}", uk: "Кошториси: {status}" },
  upcomingJobs: {
    en: "Upcoming jobs, next {n|day|day|days|days}",
    es: "Próximos trabajos, {n|día|días|días|días}",
    uk: "Найближчі роботи, {n|день|дні|днів|дня}",
  },
  whoOwesLabel: { en: "Who owes me?", es: "¿Quién me debe?", uk: "Хто мені винен?" },
  whoOwesPrompt: {
    en: "Who owes me money right now?",
    es: "¿Quién me debe dinero ahora?",
    uk: "Хто зараз винен мені гроші?",
  },
  followUpQuotesLabel: {
    en: "Follow up on open quotes",
    es: "Seguir cotizaciones",
    uk: "Нагадати про кошториси",
  },
  followUpQuotesPrompt: {
    en: "Which open quotes should I follow up on?",
    es: "¿Qué cotizaciones abiertas debo seguir?",
    uk: "Про які відкриті кошториси варто нагадати?",
  },
  statusDraft: { en: "Draft", es: "Borrador", uk: "Чернетка" },
  statusSent: { en: "Sent", es: "Enviada", uk: "Надіслано" },
  statusViewed: { en: "Viewed", es: "Vista", uk: "Переглянуто" },
  statusPaid: { en: "Paid", es: "Pagada", uk: "Оплачено" },
  statusOverdue: { en: "Overdue", es: "Vencida", uk: "Прострочено" },
  statusCancelled: { en: "Cancelled", es: "Cancelada", uk: "Скасовано" },
  statusAccepted: { en: "Accepted", es: "Aceptada", uk: "Прийнято" },
  statusDeclined: { en: "Declined", es: "Rechazada", uk: "Відхилено" },
  statusExpired: { en: "Expired", es: "Vencida", uk: "Термін минув" },
  statusWithdrawn: { en: "Withdrawn", es: "Retirada", uk: "Відкликано" },
  statusRefunded: { en: "Refunded", es: "Reembolsada", uk: "Повернено" },
  statusPartlyRefunded: {
    en: "Partly refunded",
    es: "Reembolsada en parte",
    uk: "Частково повернено",
  },

  // Revenue metric (1A)
  revenue: { en: "Revenue", es: "Ingresos", uk: "Виручка" },
  monthSoFar: { en: "{month} so far", es: "{month} hasta hoy", uk: "{month} досі" },
  revenueByWeek: {
    en: "Revenue by week, last {n|week|week|weeks|weeks}",
    es: "Ingresos por semana, últimas {n|semana|semanas|semanas|semanas}",
    uk: "Виручка по тижнях, останні {n|тиждень|тижні|тижнів|тижня}",
  },
  owed: { en: "Owed", es: "Por cobrar", uk: "До оплати" },
  jobsDone: { en: "Jobs done", es: "Trabajos hechos", uk: "Виконано робіт" },
  whatChangedLabel: { en: "What changed?", es: "¿Qué cambió?", uk: "Що змінилося?" },
  whatChangedPrompt: {
    en: "What changed in my revenue this month?",
    es: "¿Qué cambió en mis ingresos este mes?",
    uk: "Що змінилося з моєю виручкою цього місяця?",
  },

  // Day (3A)
  upNext: { en: "Up next", es: "Siguiente", uk: "Наступна" },
  tomorrowLabel: { en: "What about tomorrow?", es: "¿Y mañana?", uk: "А завтра?" },
  tomorrowPrompt: {
    en: "What's on my schedule tomorrow?",
    es: "¿Qué tengo agendado mañana?",
    uk: "Що в мене в розкладі на завтра?",
  },

  // Leads: ask about a lead, close it with Undo. "Lost" is never used.
  leadNew: { en: "New", es: "Nuevo", uk: "Новий" },
  leadContacted: { en: "Contacted", es: "Contactado", uk: "Зв'язались" },
  leadQuoted: { en: "Quoted", es: "Cotizado", uk: "Кошторис надіслано" },
  leadBooked: { en: "Booked", es: "Agendado", uk: "Заброньовано" },
  leadDeclined: { en: "Declined", es: "Rechazó", uk: "Відмовився" },
  leadUnresponsive: { en: "Unresponsive", es: "Sin respuesta", uk: "Не відповідає" },
  leadNotALead: { en: "Not a lead", es: "No es cliente potencial", uk: "Не лід" },
  leadQuietDays: {
    en: "no reply in {n|day|days|days|days}",
    es: "sin respuesta en {n|día|días|días|días}",
    uk: "без відповіді {n|день|дні|днів|дня}",
  },
  undoLabel: { en: "Undo", es: "Deshacer", uk: "Скасувати" },
  // Undo on a lead form fix.
  undoFormFixPrompt: {
    en: "Undo that form fix. {ref}",
    es: "Deshaz ese cambio del formulario. {ref}",
    uk: "Скасуй цю зміну форми. {ref}",
  },
  undoLeadPrompt: {
    en: "Undo that. Put {name}'s lead back to {status}. {ref}",
    es: "Deshazlo. Regresa el cliente potencial de {name} a {status}. {ref}",
    uk: "Скасуй це. Поверни лід {name} у статус {status}. {ref}",
  },
  // Leads funnel. Source names match village's Analytics Leads tab
  // for en and es; comms has uk where village has ru.
  leadsLabel: { en: "Leads", es: "Clientes potenciales", uk: "Ліди" },
  whyClosedLabel: { en: "Why did leads close?", es: "¿Por qué se cerraron?", uk: "Чому ліди закрились?" },
  whyClosedPrompt: {
    en: "Why did my leads close this month?",
    es: "¿Por qué se cerraron mis clientes potenciales este mes?",
    uk: "Чому мої ліди закрились цього місяця?",
  },
  sourceInstantQuote: { en: "Instant quote", es: "Cotización al instante", uk: "Миттєвий кошторис" },
  sourceBookingRequest: { en: "Booking request", es: "Solicitud de reserva", uk: "Запит на запис" },
  sourceText: { en: "Texted Vinny", es: "Le escribió a Vinny", uk: "Написали Vinny" },
  sourceDoorKnock: { en: "Door knock", es: "Puerta a puerta", uk: "Від дверей до дверей" },
  sourcePhoneCall: { en: "Phone call", es: "Llamada", uk: "Дзвінок" },
  sourceReferral: { en: "Referral", es: "Recomendación", uk: "Рекомендація" },
  sourceLeadAd: { en: "Lead ad", es: "Anuncio", uk: "Реклама" },
  sourceFacebookAd: { en: "Facebook ad", es: "Anuncio de Facebook", uk: "Реклама у Facebook" },
  sourceInstagramAd: { en: "Instagram ad", es: "Anuncio de Instagram", uk: "Реклама в Instagram" },
  sourceGoogleLsa: { en: "Google ad", es: "Anuncio de Google", uk: "Реклама Google" },
  sourceManual: { en: "Added by you", es: "Agregado por ti", uk: "Додано вами" },
} satisfies Record<string, Copy>;

export type CardCopyKey = keyof typeof COPY;

const pluralForm = (language: CardLanguage, n: number): number => {
  const rule = new Intl.PluralRules(localeTagForLanguage(language)).select(n);
  return { one: 0, few: 1, many: 2, other: 3 }[rule as "one" | "few" | "many" | "other"] ?? 3;
};

/** Card text for `key` in `language`, with {vars} and {n|one|few|many|other} plurals. */
export function cardText(
  language: CardLanguage,
  key: CardCopyKey,
  vars: Record<string, string | number> = {},
): string {
  const template = COPY[key][language] ?? COPY[key].en;
  return template.replace(/\{(\w+)(?:\|([^}]*))?\}/g, (_, name: string, forms?: string) => {
    const value = vars[name];
    if (forms !== undefined) {
      const n = Number(value ?? 0);
      const word = forms.split("|")[pluralForm(language, n)] ?? "";
      return `${n} ${word}`;
    }
    return value === undefined ? "" : String(value);
  });
}

/** The owner's language for card text; English when it cannot be read. */
export async function loadCardLanguage(
  tenantId: string,
  conversationId?: string,
): Promise<CardLanguage> {
  try {
    return await loadProviderPreferredLanguage(tenantId, conversationId);
  } catch {
    return "en";
  }
}
