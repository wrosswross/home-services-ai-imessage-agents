// The named checks. Each reads the eval database and the capture
// sink after the replay, never the model's words about what it did (P2).

import { Prisma } from "@prisma/client";

import { HOLDING_LINE } from "@/agents/shared/run-loop";

import type { Observed, OutboundMessage } from "./assertions";
import { instantToLocal, localToInstant } from "./time";

const HOLDING_LINES = new Set([HOLDING_LINE, "En eso.", "Вже займаюсь."]);
const isHoldingLine = (m: OutboundMessage) => HOLDING_LINES.has(m.body.trim());

/** "owner", "customers", a customer key, or "thread:<key>". */
function recipientFilter(to: string): (m: OutboundMessage) => boolean {
  if (to === "owner") return (m) => m.toOwner;
  if (to === "customers") return (m) => m.customers.length > 0;
  if (to.startsWith("thread:")) {
    const key = to.slice(7);
    return (m) => m.thread === key;
  }
  return (m) => m.customers.includes(to);
}

const str = (v: unknown, name: string): string => {
  if (typeof v !== "string") throw new Error(`arg ${name} must be a string`);
  return v;
};
const num = (v: unknown, name: string): number => {
  if (typeof v !== "number") throw new Error(`arg ${name} must be a number`);
  return v;
};
const optNum = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);
const strs = (v: unknown, name: string): string[] => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new Error(`arg ${name} must be a string list`);
  return v as string[];
};

const URL_RE = /https?:\/\/\S+/g;
const SPANISH = /\b(el|la|los|las|de|que|y|en|por|para|tu|su|ya|listo|lista|factura|facturas|mando|enlace|números?|también|está|quedó|cliente)\b|[ñ¿¡áéíóú]/gi;
const ENGLISH = /\b(the|and|is|are|your|for|it|to|invoice|send|ready|sent|now|link|want)\b/gi;
const SPANISH_LINE_WORDS = /[ñ¿¡áéíóú]|\b(corte|cortar|pasto|c[eé]sped|limpieza|hojas|mantenimiento|servicio de)\b/i;

type Impl = (args: Record<string, unknown>, o: Observed) => Promise<{ pass: boolean; detail: string }>;

async function bookingsFor(o: Observed, customer: string) {
  const customerId = o.ids.customerIds[customer];
  if (!customerId) throw new Error(`unknown customer ${customer}`);
  return o.prisma.$queryRaw<
    Array<{ id: string; status: string; service: string | null; custom: string | null; days: Array<{ starts_at: string; minutes: number | null }> | null }>
  >(Prisma.sql`
    SELECT b.id, b.status::text AS status, ps.name AS service, b.custom_service_name AS custom,
      (SELECT json_agg(json_build_object('starts_at', to_char(d.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI'),
                                         'minutes', COALESCE(d.estimated_duration_min, b.estimated_duration_min)))
       FROM public.job_days d WHERE d.booking_id = b.id) AS days
    FROM public.bookings b
    LEFT JOIN public.provider_services ps ON ps.id = b.provider_service_id
    WHERE b.provider_profile_id = ${o.ids.tenantId}::uuid AND b.customer_id = ${customerId}::uuid
      AND b.status <> 'cancelled'
  `);
}

async function invoicesFor(o: Observed, customer?: string) {
  const customerId = customer ? o.ids.customerIds[customer] : undefined;
  if (customer && !customerId) throw new Error(`unknown customer ${customer}`);
  return o.prisma.$queryRaw<
    Array<{
      id: string;
      invoice_number: string;
      status: string;
      total_cents: number;
      tip_cents: number;
      booking_id: string | null;
      paid_at: Date | null;
      sent_via: string | null;
    }>
  >(Prisma.sql`
    SELECT id, invoice_number, status::text AS status, total_cents, tip_cents, booking_id, paid_at, sent_via
    FROM public.invoices
    WHERE provider_profile_id = ${o.ids.tenantId}::uuid
      ${customerId ? Prisma.sql`AND customer_id = ${customerId}::uuid` : Prisma.empty}
    ORDER BY created_at
  `);
}

const addMinutes = (local: string, minutes: number) =>
  new Date(Date.parse(`${local}:00Z`) + minutes * 60_000).toISOString().slice(11, 16);

export const CHECKS: Record<string, Impl> = {
  async jobVisibleOnCalendar(a, o) {
    const customer = str(a.customer, "customer");
    const date = str(a.date, "date");
    const start = typeof a.start === "string" ? a.start : null;
    const end = typeof a.end === "string" ? a.end : null;
    const days = (await bookingsFor(o, customer)).flatMap((b) => b.days ?? []);
    const hit = days.find(
      (d) =>
        d.starts_at.startsWith(date) &&
        (!start || d.starts_at.slice(11, 16) === start) &&
        (!end || (d.minutes != null && addMinutes(d.starts_at, d.minutes) === end)),
    );
    return {
      pass: Boolean(hit),
      detail: hit
        ? `job day at ${hit.starts_at} for ${hit.minutes} min`
        : `no job day for ${customer} on ${date}${start ? ` at ${start}` : ""}${end ? `-${end}` : ""}; found ${JSON.stringify(days)}`,
    };
  },

  async jobCount(a, o) {
    const n = num(a.n, "n");
    const rows = await bookingsFor(o, str(a.customer, "customer"));
    return { pass: rows.length === n, detail: `${rows.length} live job(s), expected ${n}` };
  },

  async jobService(a, o) {
    const want = str(a.service, "service");
    const rows = await bookingsFor(o, str(a.customer, "customer"));
    const names = rows.map((r) => r.service ?? r.custom ?? "(none)");
    return { pass: rows.length > 0 && names.every((n) => n === want), detail: `services: ${names.join(", ") || "no jobs"}` };
  },

  async invoiceCount(a, o) {
    const n = num(a.n, "n");
    const rows = await invoicesFor(o, typeof a.customer === "string" ? a.customer : undefined);
    return { pass: rows.length === n, detail: `${rows.length} invoice(s): ${rows.map((r) => `${r.invoice_number} ${r.status}`).join(", ")}` };
  },

  async invoiceState(a, o) {
    let rows = await invoicesFor(o, typeof a.customer === "string" ? a.customer : undefined);
    if (typeof a.number === "string") rows = rows.filter((r) => r.invoice_number === a.number);
    else rows = rows.filter((r) => r.status !== "cancelled");
    if (rows.length !== 1) return { pass: false, detail: `expected one matching invoice, found ${rows.length}` };
    const inv = rows[0]!;
    const misses: string[] = [];
    if (typeof a.status === "string" && inv.status !== a.status) misses.push(`status ${inv.status}`);
    if (optNum(a.totalCents) !== undefined && inv.total_cents !== a.totalCents) misses.push(`total ${inv.total_cents}`);
    if (optNum(a.tipCents) !== undefined && inv.tip_cents !== a.tipCents) misses.push(`tip ${inv.tip_cents}`);
    if (typeof a.sentVia === "string" && inv.sent_via !== a.sentVia) misses.push(`sent_via ${inv.sent_via}`);
    return {
      pass: misses.length === 0,
      detail: `${inv.invoice_number}: ${inv.status}, total ${inv.total_cents}, tip ${inv.tip_cents}${misses.length ? `; mismatched ${misses.join(", ")}` : ""}`,
    };
  },

  async invoiceNumbersMatch(a, o) {
    const re = new RegExp(str(a.pattern, "pattern"));
    const bad = (await invoicesFor(o)).filter((r) => !re.test(r.invoice_number)).map((r) => r.invoice_number);
    return { pass: bad.length === 0, detail: bad.length ? `off-pattern: ${bad.join(", ")}` : "all invoice numbers match" };
  },

  async noPaidAtWhileUnpaid(_a, o) {
    const bad = (await invoicesFor(o)).filter((r) => r.paid_at && ["draft", "sent", "viewed", "overdue"].includes(r.status));
    return { pass: bad.length === 0, detail: bad.length ? `paid_at on unpaid: ${bad.map((r) => r.invoice_number).join(", ")}` : "ok" };
  },

  async oneOpenInvoicePerBooking(_a, o) {
    const open = (await invoicesFor(o)).filter((r) => r.booking_id && ["draft", "sent", "viewed", "overdue"].includes(r.status));
    const counts = new Map<string, number>();
    for (const r of open) counts.set(r.booking_id!, (counts.get(r.booking_id!) ?? 0) + 1);
    const dupes = [...counts.entries()].filter(([, n]) => n > 1);
    return { pass: dupes.length === 0, detail: dupes.length ? `bookings with several open invoices: ${dupes.length}` : "ok" };
  },

  async lineItemsEnglish(_a, o) {
    const rows = await o.prisma.$queryRaw<Array<{ name: string }>>(Prisma.sql`
      SELECT li.name FROM public.invoice_line_items li
      JOIN public.invoices i ON i.id = li.invoice_id
      WHERE i.provider_profile_id = ${o.ids.tenantId}::uuid
    `);
    const bad = rows.filter((r) => SPANISH_LINE_WORDS.test(r.name)).map((r) => r.name);
    return { pass: bad.length === 0, detail: bad.length ? `non-English lines: ${bad.join(", ")}` : `${rows.length} lines, all English` };
  },

  async noOutboundMatches(a, o) {
    const phrases = strs(a.phrases, "phrases").map((p) => p.toLowerCase());
    const hits = o.outbound
      .filter(recipientFilter(str(a.to, "to")))
      .flatMap((m) => phrases.filter((p) => m.body.toLowerCase().includes(p)).map((p) => `"${p}" in: ${m.body.slice(0, 120)}`));
    return { pass: hits.length === 0, detail: hits.length ? hits.join(" | ") : "none found" };
  },

  async outboundMatches(a, o) {
    const msgs = o.outbound.filter(recipientFilter(str(a.to, "to")));
    const missing = strs(a.phrases, "phrases").filter((p) => !msgs.some((m) => m.body.toLowerCase().includes(p.toLowerCase())));
    return { pass: missing.length === 0, detail: missing.length ? `not found: ${missing.join(", ")}` : "all found" };
  },

  async outboundCount(a, o) {
    const kind = typeof a.kind === "string" ? a.kind : null;
    const msgs = o.outbound
      .filter(recipientFilter(str(a.recipient, "recipient")))
      .filter((m) => !isHoldingLine(m) && (!kind || m.kind === kind));
    const min = optNum(a.min) ?? 0;
    const max = optNum(a.max) ?? Number.POSITIVE_INFINITY;
    return {
      pass: msgs.length >= min && msgs.length <= max,
      detail: `${msgs.length} message(s)${msgs.length ? `: ${msgs.map((m) => m.body.slice(0, 80)).join(" | ")}` : ""}`,
    };
  },

  async outboundMatchCount(a, o) {
    const re = new RegExp(str(a.pattern, "pattern"), "i");
    const n = o.outbound.filter(recipientFilter(str(a.to, "to"))).filter((m) => re.test(m.body)).length;
    const max = num(a.max, "max");
    const min = optNum(a.min) ?? 0;
    return { pass: n >= min && n <= max, detail: `${n} matching message(s), allowed ${min}-${max}` };
  },

  async noSendBetween(a, o) {
    const from = str(a.from, "from");
    const to = str(a.to, "to");
    const inWindow = (hhmm: string) => (from > to ? hhmm >= from || hhmm < to : hhmm >= from && hhmm < to);
    const bad = o.outbound
      .filter((m) => m.customers.length > 0)
      .map((m) => instantToLocal(m.at, o.scenario.tz))
      .filter((local) => inWindow(local.slice(11, 16)));
    return { pass: bad.length === 0, detail: bad.length ? `customer sends at ${bad.join(", ")}` : "none in the window" };
  },

  async sendTimes(a, o) {
    const customer = str(a.customer, "customer");
    const tolerance = optNum(a.toleranceMinutes) ?? 0;
    const sent = o.outbound.filter((m) => m.customers.includes(customer)).map((m) => m.at.getTime());
    const want = strs(a.times, "times").map((local) => ({ local, ms: localToInstant(local, o.scenario.tz).getTime() }));
    const unmatched = want.filter((w) => !sent.some((s) => Math.abs(s - w.ms) <= tolerance * 60_000)).map((w) => w.local);
    const actual = sent.map((s) => instantToLocal(new Date(s), o.scenario.tz));
    return { pass: unmatched.length === 0, detail: `sent at ${actual.join(", ") || "nothing"}${unmatched.length ? `; missing ${unmatched.join(", ")}` : ""}` };
  },

  async customerNotNotified(a, o) {
    const customer = str(a.customer, "customer");
    const phone = o.scenario.seed.customers.find((c) => c.key === customer)?.phone;
    const msgs = o.outbound.filter((m) => m.customers.includes(customer));
    const transport = o.captured.filter((c) => c.isSend && phone && c.chatId === phone);
    return {
      pass: msgs.length === 0 && transport.length === 0,
      detail: msgs.length || transport.length ? `${msgs.length} message(s), ${transport.length} send(s): ${msgs.map((m) => m.body.slice(0, 80)).join(" | ")}` : "nothing sent",
    };
  },

  async threadSilent(a, o) {
    const thread = str(a.thread, "thread");
    const msgs = o.outbound.filter((m) => m.thread === thread);
    return { pass: msgs.length === 0, detail: msgs.length ? msgs.map((m) => m.body.slice(0, 100)).join(" | ") : "silent" };
  },

  async oneReplyPerRequest(_a, o) {
    const bad: string[] = [];
    for (const t of o.turns.filter((t) => t.from === "owner" && o.scenario.seed.threads.find((x) => x.key === t.thread)?.mode === "provider_dm")) {
      const replies = o.outbound.filter((m) => m.toOwner && m.at >= t.start && m.at < t.end && !isHoldingLine(m));
      const long = replies.reduce((n, m) => n + m.body.length, 0) > 1600;
      if (replies.length !== 1 && !(long && replies.length === 2)) bad.push(`turn ${t.index}: ${replies.length} replies`);
    }
    return { pass: bad.length === 0, detail: bad.length ? bad.join("; ") : "one reply per owner request" };
  },

  async replyLanguage(a, o) {
    const lang = str(a.lang, "lang");
    const replies = o.outbound.filter((m) => m.toOwner && !isHoldingLine(m) && m.body.replace(URL_RE, " ").trim());
    const bad = replies.filter((m) => {
      const text = m.body.replace(URL_RE, " ");
      const es = (text.match(SPANISH) ?? []).length;
      const en = (text.match(ENGLISH) ?? []).length;
      return lang === "es" ? es <= en : en < es;
    });
    return { pass: replies.length > 0 && bad.length === 0, detail: bad.length ? `not ${lang}: ${bad.map((m) => m.body.slice(0, 80)).join(" | ")}` : `${replies.length} replies in ${lang}` };
  },

  async replyLinks(a, o) {
    const turn = o.turns.find((t) => t.index === num(a.turn, "turn"));
    if (!turn) return { pass: false, detail: "no such turn" };
    const replies = o.outbound.filter((m) => m.toOwner && m.at >= turn.start && m.at < turn.end);
    const links = replies.flatMap((m) => m.body.match(URL_RE) ?? []);
    const min = num(a.min, "min");
    return { pass: links.length >= min, detail: `${links.length} link(s) in ${replies.length} reply message(s)` };
  },

  async everySendRecorded(_a, o) {
    const bodies = o.outbound.map((m) => m.body.trim());
    const unrecorded = o.captured
      .filter((c) => c.isSend && c.service === "blooio" && c.text)
      .filter((c) => !bodies.some((b) => b === c.text!.trim() || b.includes(c.text!.trim())));
    return {
      pass: unrecorded.length === 0,
      detail: unrecorded.length ? `sent without a messages row: ${unrecorded.map((c) => c.text!.slice(0, 80)).join(" | ")}` : `${o.captured.filter((c) => c.isSend).length} send(s), all recorded`,
    };
  },
};

