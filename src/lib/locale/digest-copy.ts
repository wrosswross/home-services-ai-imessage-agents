import type {
  DailyDigestData,
  MonthlyDigestData,
  WeeklyDigestData,
} from "@/lib/provider/digest-data";
import {
  formatDateForLanguage,
  formatDateTimeForLanguage,
  formatTimeForLanguage,
} from "@/lib/locale/format-locale";
import { localeTagForLanguage, type SupportedLanguage } from "@/lib/locale/types";

export const VILLAGE_INBOX_URL = "https://village.example.com/inbox";
export const VILLAGE_CALENDAR_URL = "https://village.example.com/dashboard/calendar";
export const NEXTDOOR_PLAYBOOK_URL =
  "https://village.example.com/blog/how-i-found-my-clients-on-nextdoor-without-spending-a-dollar";
const FOUNDER_EMAIL = "avery@village.example.com";

const MAX_DAILY_JOBS = 3;
const MAX_WAITING_LINES = 2;

function tr(language: SupportedLanguage, en: string, es: string, uk: string): string {
  if (language === "es") return es;
  if (language === "uk") return uk;
  return en;
}

function formatCurrency(cents: number, language: SupportedLanguage): string {
  return (cents / 100).toLocaleString(localeTagForLanguage(language), {
    style: "currency",
    currency: "USD",
  });
}

function pluralJobs(count: number, language: SupportedLanguage): string {
  if (language === "es") return count === 1 ? "trabajo" : "trabajos";
  if (language === "uk") return count === 1 ? "робота" : "роботи";
  return count === 1 ? "job" : "jobs";
}

function pluralDays(count: number, language: SupportedLanguage): string {
  if (language === "es") return count === 1 ? "día" : "días";
  if (language === "uk") return count === 1 ? "день" : "дні";
  return count === 1 ? "day" : "days";
}

function firstName(full: string): string {
  return full.trim().split(/\s+/)[0] || full;
}

function joinNames(names: string[], language: SupportedLanguage): string {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0]!;
  if (names.length === 2) {
    return tr(language, `${names[0]} and ${names[1]}`, `${names[0]} y ${names[1]}`, `${names[0]} і ${names[1]}`);
  }
  const last = names[names.length - 1];
  const head = names.slice(0, -1).join(", ");
  return tr(language, `${head}, and ${last}`, `${head} y ${last}`, `${head} і ${last}`);
}

export type DailyDigestCard = {
  subject: string;
  headline: string;
  jobLines: string[];
  moreJobs: number;
  waitingLines: string[];
  ctaLabel: string;
  ctaUrl: string;
};

function waitingCount(data: DailyDigestData): number {
  return (
    data.overdueInvoices.length +
    (data.needsYouItems?.length ?? 0) +
    (data.newMessageCount > 0 ? 1 : 0)
  );
}

function jobLine(
  job: DailyDigestData["todaysJobs"][number],
  language: SupportedLanguage,
): string {
  const time = formatTimeForLanguage(job.scheduledAt, language, {
    hour: "numeric",
    minute: "2-digit",
  });
  const service =
    job.serviceName ??
    tr(language, "Service", "Servicio", "Послуга");
  return `${time} ${firstName(job.customerName)} · ${service}`;
}

function collectWaitingLines(
  data: DailyDigestData,
  language: SupportedLanguage,
): string[] {
  const lines: string[] = [];

  for (const inv of data.overdueInvoices) {
    const amt = formatCurrency(inv.totalCents, language);
    lines.push(
      tr(
        language,
        `Invoice ${inv.invoiceNumber} for ${inv.customerName} is ${inv.daysSinceSent} days overdue (${amt})`,
        `Factura ${inv.invoiceNumber} de ${inv.customerName} vencida hace ${inv.daysSinceSent} días (${amt})`,
        `Рахунок ${inv.invoiceNumber} для ${inv.customerName} прострочено ${inv.daysSinceSent} днів (${amt})`,
      ),
    );
    if (lines.length >= MAX_WAITING_LINES) return lines;
  }

  for (const item of data.needsYouItems ?? []) {
    lines.push(
      `${item.title} (${item.ageDays} ${pluralDays(item.ageDays, language)})`,
    );
    if (lines.length >= MAX_WAITING_LINES) return lines;
  }

  if (lines.length >= MAX_WAITING_LINES) return lines;

  const preview = data.newMessagePreviews?.[0];
  if (preview) {
    lines.push(`${preview.customerName}: "${preview.bodyPreview}"`);
  } else if (data.newMessageCount > 0) {
    const n = data.newMessageCount;
    lines.push(
      tr(
        language,
        n === 1 ? "1 new customer message" : `${n} new customer messages`,
        n === 1 ? "1 mensaje nuevo de clientes" : `${n} mensajes nuevos de clientes`,
        n === 1 ? "1 нове повідомлення від клієнтів" : `${n} нових повідомлень від клієнтів`,
      ),
    );
  }

  return lines.slice(0, MAX_WAITING_LINES);
}

function waitingSubjectBit(
  data: DailyDigestData,
  count: number,
  language: SupportedLanguage,
): string {
  const onlyOverdue =
    data.overdueInvoices.length > 0 &&
    (data.needsYouItems?.length ?? 0) === 0 &&
    data.newMessageCount === 0;
  if (onlyOverdue) {
    return tr(language, "invoice overdue", "factura vencida", "прострочений рахунок");
  }
  if (count === 1) {
    return tr(language, "1 waiting on you", "1 pendiente", "1 чекає на тебе");
  }
  return tr(
    language,
    `${count} waiting on you`,
    `${count} pendientes`,
    `${count} чекають на тебе`,
  );
}

function buildDailySubject(
  data: DailyDigestData,
  language: SupportedLanguage,
): string {
  const jobs = data.todaysJobs;
  const waiting = waitingCount(data);

  if (jobs.length === 1) {
    const job = jobs[0]!;
    const time = formatTimeForLanguage(job.scheduledAt, language, {
      hour: "numeric",
      minute: "2-digit",
    });
    const who = `${firstName(job.customerName)} at ${time}`;
    if (waiting > 0) return `${who} · ${waitingSubjectBit(data, waiting, language)}`;
    return who;
  }

  if (jobs.length > 1) {
    const jobsBit = tr(
      language,
      `${jobs.length} jobs today`,
      `${jobs.length} ${pluralJobs(jobs.length, language)} hoy`,
      `${jobs.length} ${pluralJobs(jobs.length, language)} сьогодні`,
    );
    if (waiting > 0) return `${jobsBit} · ${waitingSubjectBit(data, waiting, language)}`;
    return jobsBit;
  }

  const preview = data.newMessagePreviews?.[0];
  if (jobs.length === 0 && preview && data.overdueInvoices.length === 0) {
    return tr(
      language,
      `${firstName(preview.customerName)} messaged you`,
      `${firstName(preview.customerName)} te escribió`,
      `${firstName(preview.customerName)} написав тобі`,
    );
  }

  if (waiting > 0) {
    return waitingSubjectBit(data, waiting, language).replace(/^./, (c) => c.toUpperCase());
  }

  return tr(language, "Village daily brief", "Resumen diario de Village", "Щоденний звіт Village");
}

function buildDailyHeadline(
  data: DailyDigestData,
  language: SupportedLanguage,
): string {
  const jobs = data.todaysJobs.length;
  const waiting = waitingCount(data);
  const first = data.todaysJobs[0];

  if (jobs === 1 && waiting === 0 && first) {
    const time = formatTimeForLanguage(first.scheduledAt, language, {
      hour: "numeric",
      minute: "2-digit",
    });
    return `${firstName(first.customerName)} at ${time}.`;
  }

  if (jobs > 0 && waiting > 0) {
    const jobBit = tr(
      language,
      jobs === 1 ? "1 job today" : `${jobs} jobs today`,
      jobs === 1 ? "1 trabajo hoy" : `${jobs} trabajos hoy`,
      jobs === 1 ? "1 робота сьогодні" : `${jobs} робіт сьогодні`,
    );
    const waitBit = tr(
      language,
      waiting === 1 ? "1 thing waiting." : `${waiting} things waiting.`,
      waiting === 1 ? "1 pendiente." : `${waiting} pendientes.`,
      waiting === 1 ? "1 справа чекає." : `${waiting} справ чекають.`,
    );
    return `${jobBit}. ${waitBit}`;
  }

  if (jobs > 0) {
    return tr(
      language,
      jobs === 1 ? "1 job today." : `${jobs} jobs today.`,
      jobs === 1 ? "1 trabajo hoy." : `${jobs} trabajos hoy.`,
      jobs === 1 ? "1 робота сьогодні." : `${jobs} робіт сьогодні.`,
    );
  }

  if (waiting > 0) {
    return tr(
      language,
      waiting === 1 ? "1 thing waiting on you." : `${waiting} things waiting on you.`,
      waiting === 1 ? "1 pendiente para ti." : `${waiting} pendientes para ti.`,
      waiting === 1 ? "1 справа чекає на тебе." : `${waiting} справ чекають на тебе.`,
    );
  }

  return tr(language, "Nothing waiting today.", "Nada pendiente hoy.", "Сьогодні нічого не чекає.");
}

export function buildDailyDigestCard(
  data: DailyDigestData,
  language: SupportedLanguage,
): DailyDigestCard {
  const jobLines = data.todaysJobs.slice(0, MAX_DAILY_JOBS).map((job) => jobLine(job, language));
  const moreJobs = Math.max(0, data.todaysJobs.length - MAX_DAILY_JOBS);
  const waitingLines = collectWaitingLines(data, language);
  const ctaUrl = waitingLines.length > 0 ? VILLAGE_INBOX_URL : VILLAGE_CALENDAR_URL;

  return {
    subject: buildDailySubject(data, language),
    headline: buildDailyHeadline(data, language),
    jobLines,
    moreJobs,
    waitingLines,
    ctaLabel: tr(language, "Open Village", "Abrir Village", "Відкрити Village"),
    ctaUrl,
  };
}

export function buildDailyDigestSubject(
  data: DailyDigestData,
  language: SupportedLanguage,
): string {
  return buildDailyDigestCard(data, language).subject;
}

export function buildDailyDigestBody(
  data: DailyDigestData,
  language: SupportedLanguage,
): string {
  const card = buildDailyDigestCard(data, language);
  const lines: string[] = [card.headline, ""];

  if (card.jobLines.length > 0) {
    lines.push(...card.jobLines);
    if (card.moreJobs > 0) {
      lines.push(
        tr(
          language,
          `and ${card.moreJobs} more`,
          `y ${card.moreJobs} más`,
          `і ще ${card.moreJobs}`,
        ),
      );
    }
    lines.push("");
  }

  if (card.waitingLines.length > 0) {
    lines.push(...card.waitingLines.map((line) => `- ${line}`));
    lines.push("");
  }

  lines.push(`${card.ctaLabel}: ${card.ctaUrl}`);
  return lines.join("\n").trimEnd();
}

type WeeklyPlay =
  | { kind: "setup_services" }
  | { kind: "share_booking"; bookingUrl: string }
  | { kind: "nextdoor" }
  | { kind: "rebook"; names: string[]; weeksSince: number };

function pickWeeklyPlay(data: WeeklyDigestData): WeeklyPlay {
  if (data.lifetimeJobsCompleted === 0) {
    if (!data.hasServiceMenu) return { kind: "setup_services" };
    if (data.bookingUrl) return { kind: "share_booking", bookingUrl: data.bookingUrl };
    return { kind: "nextdoor" };
  }
  if (data.rebookCandidates.length > 0) {
    return {
      kind: "rebook",
      names: data.rebookCandidates.map((c) => c.firstName),
      weeksSince: Math.min(...data.rebookCandidates.map((c) => c.weeksSince)),
    };
  }
  if (data.bookingUrl) return { kind: "share_booking", bookingUrl: data.bookingUrl };
  return { kind: "nextdoor" };
}

function weeklyPlayLines(
  play: WeeklyPlay,
  language: SupportedLanguage,
  opts: { isNewProvider: boolean },
): string[] {
  const lines: string[] = [];

  if (play.kind === "rebook") {
    const names = joinNames(play.names, language);
    const first = play.names[0] ?? "them";
    const singular = play.names.length === 1;
    lines.push(
      tr(
        language,
        singular
          ? `${names} has not booked in ${play.weeksSince}+ weeks. Reply "text ${first}" and I'll draft it.`
          : `${names} have not booked in ${play.weeksSince}+ weeks. Reply "text ${first}" and I'll draft it.`,
        singular
          ? `${names} no reserva desde hace ${play.weeksSince}+ semanas. Responde "escribe a ${first}" y lo redacto.`
          : `${names} no reservan desde hace ${play.weeksSince}+ semanas. Responde "escribe a ${first}" y lo redacto.`,
        singular
          ? `${names} не бронював ${play.weeksSince}+ тижнів. Відповідай "напиши ${first}" і я підготую текст.`
          : `${names} не бронювали ${play.weeksSince}+ тижнів. Відповідай "напиши ${first}" і я підготую текст.`,
      ),
    );
    return lines;
  }

  if (opts.isNewProvider) {
    lines.push(
      tr(
        language,
        "You haven't booked a job yet.",
        "Aún no tienes trabajos reservados.",
        "Ви ще не забронювали жодної роботи.",
      ),
    );
  } else {
    lines.push(
      tr(
        language,
        "Nothing on the books next week.",
        "No hay nada reservado la próxima semana.",
        "На наступний тиждень нічого не заброньовано.",
      ),
    );
  }

  if (play.kind === "setup_services") {
    lines.push(
      tr(
        language,
        "Add your services and prices so you can send a quote in seconds.",
        "Agrega tus servicios y precios para enviar cotizaciones en segundos.",
        "Додайте послуги та ціни, щоб надсилати кошториси за секунди.",
      ),
    );
  } else if (play.kind === "share_booking") {
    lines.push(
      tr(
        language,
        `Share your booking page so customers can request work: ${play.bookingUrl}`,
        `Comparte tu página de reservas: ${play.bookingUrl}`,
        `Поділіться сторінкою бронювання: ${play.bookingUrl}`,
      ),
    );
  } else {
    lines.push(
      tr(
        language,
        `A weekly Nextdoor post still works. How Village operators do it: ${NEXTDOOR_PLAYBOOK_URL}`,
        `Un post semanal en Nextdoor sigue funcionando. Cómo lo hacen operadores de Village: ${NEXTDOOR_PLAYBOOK_URL}`,
        `Щотижневий пост у Nextdoor досі працює. Як це роблять оператори Village: ${NEXTDOOR_PLAYBOOK_URL}`,
      ),
    );
  }

  if (opts.isNewProvider) {
    lines.push(
      tr(
        language,
        'Already have a job lined up? Reply with the details ("Add a job for Jane on Friday at 2pm") and I\'ll put it on your calendar.',
        '¿Ya tienes un trabajo? Respóndeme con los detalles ("Agenda a Jane el viernes a las 2pm") y lo pongo en tu calendario.',
        'Вже маєте роботу? Напишіть деталі ("Додай Jane у п\'ятницю о 14:00"), і я внесу її в календар.',
      ),
    );
    lines.push(
      tr(
        language,
        `Stuck? Reply here or email Avery at ${FOUNDER_EMAIL}.`,
        `¿Estás atascado? Responde aquí o escribe a Avery: ${FOUNDER_EMAIL}.`,
        `Застрягли? Відповідайте тут або напишіть Avery: ${FOUNDER_EMAIL}.`,
      ),
    );
  }

  return lines;
}

export function buildWeeklyDigestSubject(
  weekStart: Date,
  weekEnd: Date,
  language: SupportedLanguage,
): string {
  const startLabel = formatDateForLanguage(weekStart, language, {
    month: "short",
    day: "numeric",
  });
  const endLabel = formatDateForLanguage(
    new Date(weekEnd.getTime() - 86_400_000),
    language,
    { month: "short", day: "numeric" },
  );
  if (language === "es") return `Resumen semanal de Village, ${startLabel} - ${endLabel}`;
  if (language === "uk") return `Тижневий звіт Village, ${startLabel} - ${endLabel}`;
  return `Village Weekly Recap, ${startLabel} - ${endLabel}`;
}

export function buildWeeklyDigestBody(data: WeeklyDigestData, language: SupportedLanguage): string {
  const lines: string[] = [];

  lines.push(tr(language, "Week in Review", "Semana en revisión", "Підсумок тижня"));
  if (language === "es") {
    lines.push(`  Trabajos completados:    ${data.jobsCompleted}`);
    lines.push(`  Ingresos cobrados:      ${formatCurrency(data.revenueCents, language)}`);
    lines.push(`  Clientes nuevos:        ${data.newCustomers}`);
  } else if (language === "uk") {
    lines.push(`  Завершено робіт:        ${data.jobsCompleted}`);
    lines.push(`  Отримано доходу:       ${formatCurrency(data.revenueCents, language)}`);
    lines.push(`  Нових клієнтів:        ${data.newCustomers}`);
  } else {
    lines.push(`  Jobs completed:    ${data.jobsCompleted}`);
    lines.push(`  Revenue collected: ${formatCurrency(data.revenueCents, language)}`);
    lines.push(`  New customers:     ${data.newCustomers}`);
  }

  if (data.quotesSent > 0) {
    const rate = Math.round((data.quotesAccepted / data.quotesSent) * 100);
    if (language === "es") {
      lines.push(`  Conversión de cotiz.:   ${rate}% (${data.quotesAccepted}/${data.quotesSent})`);
    } else if (language === "uk") {
      lines.push(`  Конверсія кошторисів:  ${rate}% (${data.quotesAccepted}/${data.quotesSent})`);
    } else {
      lines.push(`  Quote conversion:  ${rate}% (${data.quotesAccepted}/${data.quotesSent})`);
    }
  } else if (language === "es") {
    lines.push("  Cotizaciones enviadas:  0");
  } else if (language === "uk") {
    lines.push("  Надіслано кошторисів:   0");
  } else {
    lines.push("  Quotes sent:       0");
  }
  lines.push("");

  lines.push(tr(language, "Next Week Preview", "Próxima semana", "Наступний тиждень"));
  if (data.upcomingJobsCount > 0) {
    if (language === "es") {
      lines.push(`  Trabajos próximos:     ${data.upcomingJobsCount}`);
      lines.push(`  Ingresos estimados:    ${formatCurrency(data.upcomingRevenueCents, language)}`);
    } else if (language === "uk") {
      lines.push(`  Майбутніх робіт:       ${data.upcomingJobsCount}`);
      lines.push(`  Очікуваний дохід:     ${formatCurrency(data.upcomingRevenueCents, language)}`);
    } else {
      lines.push(`  Upcoming jobs:     ${data.upcomingJobsCount}`);
      lines.push(`  Estimated revenue: ${formatCurrency(data.upcomingRevenueCents, language)}`);
    }
  } else if (language === "es") {
    lines.push("  Aún no hay trabajos programados.");
  } else if (language === "uk") {
    lines.push("  Ще немає запланованих робіт.");
  } else {
    lines.push("  No jobs scheduled yet.");
  }

  const quietWeek =
    data.jobsCompleted === 0 &&
    data.quotesSent === 0 &&
    data.upcomingJobsCount === 0;
  if (quietWeek) {
    lines.push("");
    lines.push(
      ...weeklyPlayLines(pickWeeklyPlay(data), language, {
        isNewProvider: data.lifetimeJobsCompleted === 0,
      }),
    );
  }

  return lines.join("\n");
}

function formatDelta(current: number, prior: number, language: SupportedLanguage): string {
  if (prior === 0) {
    if (current > 0) {
      return language === "es" ? "(nuevo)" : language === "uk" ? "(нове)" : "(new)";
    }
    return "";
  }
  const pct = ((current - prior) / prior) * 100;
  const sign = pct >= 0 ? "+" : "";
  if (language === "es") return `${sign}${pct.toFixed(0)}% vs mes anterior`;
  if (language === "uk") return `${sign}${pct.toFixed(0)}% vs минулий місяць`;
  return `${sign}${pct.toFixed(0)}% vs last month`;
}

function formatDeltaAbs(current: number, prior: number, language: SupportedLanguage): string {
  const diff = current - prior;
  if (diff === 0) {
    return language === "es"
      ? "(igual que el mes anterior)"
      : language === "uk"
        ? "(як минулого місяця)"
        : "(same as last month)";
  }
  const sign = diff > 0 ? "+" : "";
  if (language === "es") return `${sign}${diff} vs mes anterior`;
  if (language === "uk") return `${sign}${diff} vs минулий місяць`;
  return `${sign}${diff} vs last month`;
}

export function buildMonthlyDigestSubject(monthStart: Date, language: SupportedLanguage): string {
  const monthLabel = formatDateForLanguage(monthStart, language, {
    month: "long",
    year: "numeric",
  });
  if (language === "es") return `Informe mensual de Village, ${monthLabel}`;
  if (language === "uk") return `Місячний звіт Village, ${monthLabel}`;
  return `Village Monthly Report, ${monthLabel}`;
}

export function buildMonthlyDigestBody(
  data: MonthlyDigestData,
  monthStart: Date,
  language: SupportedLanguage,
): string {
  const lines: string[] = [];
  const monthLabel = formatDateForLanguage(monthStart, language, {
    month: "long",
    year: "numeric",
  });
  const cm = data.currentMonth;
  const pm = data.priorMonth;

  if (language === "es") {
    lines.push(`Rendimiento este mes (${monthLabel})`);
  } else if (language === "uk") {
    lines.push(`Результати цього місяця (${monthLabel})`);
  } else {
    lines.push(`Performance This Month (${monthLabel})`);
  }
  lines.push("");

  if (language === "es") {
    lines.push(`  Ingresos:         ${formatCurrency(cm.revenueCents, language)}    ${formatDelta(cm.revenueCents, pm.revenueCents, language)}`);
    lines.push(`  Trabajos hechos:  ${cm.jobsCompleted}    ${formatDeltaAbs(cm.jobsCompleted, pm.jobsCompleted, language)}`);
    lines.push(`  Clientes nuevos:  ${cm.newCustomers}`);
  } else if (language === "uk") {
    lines.push(`  Дохід:            ${formatCurrency(cm.revenueCents, language)}    ${formatDelta(cm.revenueCents, pm.revenueCents, language)}`);
    lines.push(`  Завершено робіт:  ${cm.jobsCompleted}    ${formatDeltaAbs(cm.jobsCompleted, pm.jobsCompleted, language)}`);
    lines.push(`  Нових клієнтів:   ${cm.newCustomers}`);
  } else {
    lines.push(`  Revenue:         ${formatCurrency(cm.revenueCents, language)}    ${formatDelta(cm.revenueCents, pm.revenueCents, language)}`);
    lines.push(`  Jobs completed:  ${cm.jobsCompleted}    ${formatDeltaAbs(cm.jobsCompleted, pm.jobsCompleted, language)}`);
    lines.push(`  New customers:   ${cm.newCustomers}`);
  }

  if (cm.quotesSent > 0) {
    const rate = Math.round((cm.quotesAccepted / cm.quotesSent) * 100);
    if (language === "es") {
      lines.push(`  Tasa de cotiz.:   ${rate}% (${cm.quotesAccepted}/${cm.quotesSent})`);
    } else if (language === "uk") {
      lines.push(`  Конверсія кошт.:  ${rate}% (${cm.quotesAccepted}/${cm.quotesSent})`);
    } else {
      lines.push(`  Quote rate:      ${rate}% (${cm.quotesAccepted}/${cm.quotesSent})`);
    }
  }

  if (cm.avgJobValueCents > 0) {
    if (language === "es") {
      lines.push(`  Valor prom. trabajo: ${formatCurrency(cm.avgJobValueCents, language)}`);
    } else if (language === "uk") {
      lines.push(`  Серед. вартість роботи: ${formatCurrency(cm.avgJobValueCents, language)}`);
    } else {
      lines.push(`  Avg job value:   ${formatCurrency(cm.avgJobValueCents, language)}`);
    }
  }
  lines.push("");

  if (data.topCustomers.length > 0) {
    lines.push(language === "es" ? "Mejores clientes" : language === "uk" ? "Топ клієнти" : "Top Customers");
    data.topCustomers.forEach((c, i) => {
      lines.push(`  ${i + 1}. ${c.name} - ${formatCurrency(c.revenueCents, language)}`);
    });
    lines.push("");
  }

  if (data.aiUsage.messagesHandled > 0) {
    const costDollars = Number(data.aiUsage.totalCostMicros) / 1_000_000;
    const costStr = costDollars.toLocaleString(localeTagForLanguage(language), {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    lines.push(language === "es" ? "Uso de IA" : language === "uk" ? "Використання AI" : "AI Usage");
    if (language === "es") {
      lines.push(`  Mensajes atendidos: ${data.aiUsage.messagesHandled}`);
      lines.push(`  Costo: ${costStr}`);
    } else if (language === "uk") {
      lines.push(`  Оброблено повідомлень: ${data.aiUsage.messagesHandled}`);
      lines.push(`  Вартість: ${costStr}`);
    } else {
      lines.push(`  Messages handled: ${data.aiUsage.messagesHandled}`);
      lines.push(`  Cost: ${costStr}`);
    }
  }

  return lines.join("\n");
}

export function formatDigestTimestamp(date: Date, language: SupportedLanguage): string {
  return formatDateTimeForLanguage(date, language, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
}
