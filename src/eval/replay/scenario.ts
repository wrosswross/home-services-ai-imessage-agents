// One JSON file per scenario in evals/scenarios/. A scenario is a
// replay of a real owner thread (names, phones and emails replaced, G5) with
// the records and messages that must exist afterwards.
//
// Times are the provider's wall clock ("2026-11-10T21:40") in the scenario's
// time zone. The world builder turns them into instants, or keeps the digits
// for booking columns (wall-clock convention R3).

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

const localTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "local wall time like 2026-11-10T21:40");
const hhmm = z.string().regex(/^\d{2}:\d{2}$/);
// G5 asks for 555 numbers, but every send path refuses 555 as non-routable
// (isNonRoutableNanpPhone), so a replay would only test that guard. 999 is an
// unassigned area code: no real person has one, and the capture sink keeps
// every send in the harness anyway.
const phone = z.string().regex(/^\+1999200\d{4}$/, "use a +1 999-200-xxxx test number");
const email = z
  .string()
  .email()
  .refine((v) => v.endsWith(".example.com") || v.endsWith("@example.com"), "use example.com");
const key = z.string().regex(/^[a-z][a-z0-9-]*$/);

const line = z.object({
  name: z.string().min(1),
  unitPriceCents: z.number().int().nonnegative(),
  quantity: z.number().int().positive().default(1),
});

const policyKeys = z
  .object({
    calendarInvites: z.boolean(),
    appointmentConfirmations24h: z.boolean(),
    appointmentReminders30m: z.boolean(),
    statusUpdates: z.boolean(),
    reviewRequests: z.boolean(),
    receiptDelivery: z.boolean(),
    quoteFollowUps: z.boolean(),
    paymentReminders: z.boolean(),
  })
  .partial();

const provider = z.object({
  businessName: z.string().min(1),
  owner: z.object({ firstName: z.string(), lastName: z.string(), phone, email }),
  hours: z.object({
    days: z.array(z.number().int().min(0).max(6)).min(1),
    start: hhmm,
    end: hhmm,
  }),
  services: z
    .array(
      z.object({
        name: z.string(),
        priceCents: z.number().int().nonnegative(),
        durationMin: z.number().int().positive().default(60),
      }),
    )
    .min(1),
  plan: z.enum(["free", "lite", "pro"]).default("free"),
  /** Card payments set up (payouts_ready_at). */
  cardPayments: z.boolean().default(false),
  paymentNote: z.string().nullable().default(null),
  /** Overrides on the default customer message toggles. */
  customerMessages: policyKeys.default({}),
  /** The owner's answer to "send invoices as soon as I make them?". */
  autoSendDocuments: z.boolean().nullable().default(null),
  language: z.enum(["en", "es"]).default("en"),
  nextInvoiceNumber: z.number().int().positive().default(1),
  settingsChanges: z
    .array(z.object({ at: localTime, summary: z.string(), patch: z.record(z.string(), z.unknown()) }))
    .default([]),
});

const customer = z.object({
  key,
  name: z.string().min(1),
  phone: phone.optional(),
  email: email.optional(),
  address: z.string().optional(),
});

const job = z.object({
  key,
  customer: key,
  service: z.string(),
  start: localTime,
  end: localTime,
  priceCents: z.number().int().nonnegative().optional(),
  status: z.enum(["confirmed", "completed", "cancelled"]).default("confirmed"),
  createdAt: localTime.optional(),
});

const invoice = z.object({
  key,
  number: z.string().regex(/^(VLG|INV)-\d{4}$/),
  customer: key,
  job: key.optional(),
  status: z.enum(["draft", "sent", "viewed", "paid", "overdue", "cancelled"]),
  lines: z.array(line).min(1),
  tipCents: z.number().int().nonnegative().default(0),
  createdAt: localTime,
  sentAt: localTime.optional(),
  paidAt: localTime.optional(),
});

const historyMessage = z.object({
  /** "owner", "vinny" or a customer key. */
  from: z.string(),
  text: z.string().min(1),
  at: localTime,
});

const thread = z.object({
  key,
  mode: z.enum(["provider_dm", "customer_group", "homeowner_dm"]),
  /** Customers in this thread (groups and customer DMs). */
  customers: z.array(key).default([]),
  /** Vinny muted in this group. */
  muted: z.boolean().default(false),
  history: z.array(historyMessage).default([]),
});

const check = z.object({
  check: z.string(),
  args: z.record(z.string(), z.unknown()).default({}),
  /** The requirement this check proves, in a few words. */
  why: z.string().optional(),
});

const turn = z.union([
  z.object({
    /** "owner" or a customer key. */
    from: z.string(),
    thread: key,
    text: z.string().min(1),
    channel: z.literal("sms").default("sms"),
    /** When the text arrives; defaults to two minutes after the last step. */
    at: localTime.optional(),
  }),
  z.object({
    /**
     * Let time pass (holds, debounces, quiet hours). Crons in both apps run
     * every `tickEveryMinutes` of it, `cronRepeats` times per tick (a cron that
     * fires twice must not send twice).
     */
    waitMinutes: z.number().positive(),
    tickEveryMinutes: z.number().positive().default(5),
    cronRepeats: z.number().int().min(1).max(3).default(1),
  }),
  z.object({
    /** Jump the clock forward with nothing running in between. */
    advanceTo: localTime,
  }),
  z.object({
    /** Someone who isn't the owner opens this invoice's link. */
    openInvoice: z.string().regex(/^(VLG|INV)-\d{4}$/),
  }),
]);

export const scenarioSchema = z
  .object({
    id: z.string().regex(/^[A-Z]{2,3}-\d{4}$/),
    title: z.string(),
    /** Spec principles this scenario checks (P1-P8). */
    principles: z.array(z.string().regex(/^P[1-8]$/)).min(1),
    /** What went wrong in production, from the evidence log. */
    evidence: z.string(),
    tz: z.string(),
    /** The provider's wall clock when the scenario starts. */
    clock: localTime,
    seed: z.object({
      provider,
      customers: z.array(customer).default([]),
      jobs: z.array(job).default([]),
      invoices: z.array(invoice).default([]),
      threads: z.array(thread).min(1),
    }),
    turns: z.array(turn).min(1),
    expect: z.object({
      db: z.array(check).default([]),
      outbound: z.array(check).default([]),
      replies: z
        .array(
          z.object({
            /** 1-based index among the text turns. */
            turn: z.number().int().positive(),
            /** What Vinny should say (spec D target replies). */
            target: z.string(),
            notes: z.string().optional(),
          }),
        )
        .default([]),
    }),
  })
  .superRefine((s, ctx) => {
    const customers = new Set(s.seed.customers.map((c) => c.key));
    const threads = new Set(s.seed.threads.map((t) => t.key));
    const jobs = new Set(s.seed.jobs.map((j) => j.key));
    const bad = (message: string) => ctx.addIssue({ code: "custom", message });
    for (const j of s.seed.jobs) if (!customers.has(j.customer)) bad(`job ${j.key}: unknown customer ${j.customer}`);
    for (const i of s.seed.invoices) {
      if (!customers.has(i.customer)) bad(`invoice ${i.key}: unknown customer ${i.customer}`);
      if (i.job && !jobs.has(i.job)) bad(`invoice ${i.key}: unknown job ${i.job}`);
    }
    for (const t of s.seed.threads) {
      for (const c of t.customers) if (!customers.has(c)) bad(`thread ${t.key}: unknown customer ${c}`);
      if (t.mode !== "provider_dm" && t.customers.length === 0) bad(`thread ${t.key}: needs a customer`);
      for (const m of t.history) {
        if (m.from !== "owner" && m.from !== "vinny" && !t.customers.includes(m.from)) {
          bad(`thread ${t.key}: history from ${m.from} who isn't in it`);
        }
      }
    }
    if (!s.seed.threads.some((t) => t.mode === "provider_dm")) bad("every scenario needs the owner's DM thread");
    s.turns.forEach((t, i) => {
      if (!("text" in t)) return;
      if (!threads.has(t.thread)) bad(`turn ${i + 1}: unknown thread ${t.thread}`);
      if (t.from !== "owner" && !customers.has(t.from)) bad(`turn ${i + 1}: unknown sender ${t.from}`);
    });
    const textTurns = s.turns.filter((t) => "text" in t).length;
    for (const r of s.expect.replies) if (r.turn > textTurns) bad(`reply target for turn ${r.turn}, only ${textTurns} text turns`);
  });

export type Scenario = z.infer<typeof scenarioSchema>;
export type ScenarioTurn = Scenario["turns"][number];
export type TextTurn = Extract<ScenarioTurn, { text: string }>;
export type Check = Scenario["expect"]["db"][number];

/** evals/scenarios at the repo root. */
export function scenariosDir(repoRoot: string = process.cwd()): string {
  return path.join(repoRoot, "evals", "scenarios");
}

/** Every scenario file, parsed. Throws with the file name on a bad one. */
export function loadScenarios(dir: string = scenariosDir()): Scenario[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => {
      const raw = JSON.parse(readFileSync(path.join(dir, f), "utf8")) as unknown;
      const parsed = scenarioSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(`${f}: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
      }
      if (`${parsed.data.id}.json` !== f) throw new Error(`${f}: id ${parsed.data.id} must match the file name`);
      return parsed.data;
    });
}
