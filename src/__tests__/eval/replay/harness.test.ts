// The replay harness's own pieces, tested without a model or a
// database: scenario files, time conversion, the shared clock file, the
// capture sink, the inline Inngest runner, outbound checks and the judge prompt.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/inngest", () => ({ inngest: { send: vi.fn() } }));
vi.mock("@/lib/claude", () => ({ callClaude: vi.fn(), CLAUDE_OPUS: "opus" }));
vi.mock("@/agents/shared/run-loop", () => ({ HOLDING_LINE: "On it." }));

import type { Observed, OutboundMessage } from "@/eval/replay/assertions";
import { CHECKS } from "@/eval/replay/checks";
import { installCaptureSink } from "@/eval/replay/capture";
import { advanceClock, readOffsetSeconds, setClock } from "@/eval/replay/clock";
import { durationMs, installInlineInngest, matchesIf } from "@/eval/replay/inline-inngest";
import { fillTemplate, judgeFields, loadJudgePrompt } from "@/eval/replay/judge";
import { loadScenarios, scenarioSchema } from "@/eval/replay/scenario";
import { instantToLocal, localToInstant } from "@/eval/replay/time";
import { buildWorldRows, evalId, worldIds } from "@/eval/replay/world";
import { inngest } from "@/lib/inngest";

const scenarios = loadScenarios();

describe("scenario files", () => {
  it("the eight scenarios exist and parse", () => {
    expect(scenarios.map((s) => s.id).sort()).toEqual(
      ["REM-0727", "SC-1110", "SC-1111", "SC-1113", "SC-1114", "SC-1117", "SC-1119", "SC-1122"],
    );
  });

  it("every check a scenario names exists", () => {
    const names = scenarios.flatMap((s) => [...s.expect.db, ...s.expect.outbound].map((c) => c.check));
    expect(names.filter((n) => !(n in CHECKS))).toEqual([]);
  });

  it("no real-looking phone or email gets in", () => {
    const bad = structuredClone(scenarios[0]!) as unknown as { seed: { customers: unknown[] } };
    bad.seed.customers.push({ key: "x", name: "X", phone: "+14045551234" });
    expect(scenarioSchema.safeParse(bad).success).toBe(false);
    bad.seed.customers.pop();
    bad.seed.customers.push({ key: "x", name: "X", email: "x@mailbox.invalid" });
    expect(scenarioSchema.safeParse(bad).success).toBe(false);
  });

  it("customer-facing scenario text has no em dashes", () => {
    for (const s of scenarios) {
      const texts = [...s.seed.threads.flatMap((t) => t.history.map((m) => m.text)), ...s.expect.replies.map((r) => r.target)];
      expect(texts.filter((t) => /[—–]/.test(t)), s.id).toEqual([]);
    }
  });

  it("every world builds with stable ids", () => {
    for (const s of scenarios) {
      const rows = buildWorldRows(s);
      expect(rows.length).toBeGreaterThan(10);
      expect(buildWorldRows(s)).toEqual(rows);
    }
    expect(evalId("A", "b")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("bookings keep wall-clock digits; other times are real instants", () => {
    const s = scenarios.find((x) => x.id === "SC-1117")!;
    const rows = buildWorldRows(s);
    const booking = rows.find((r) => r.table === "public.bookings")!;
    expect(booking.values.scheduled_at).toBe("2026-11-18T09:00:00.000Z");
    const user = rows.find((r) => r.table === "public.users")!;
    expect(user.values.created_at).toBe("2026-11-17T15:00:00.000Z");
  });
});

describe("time conversion", () => {
  it("handles summer and winter in New York", () => {
    expect(localToInstant("2026-07-28T06:30", "America/New_York").toISOString()).toBe("2026-07-28T10:30:00.000Z");
    expect(localToInstant("2026-12-08T06:30", "America/New_York").toISOString()).toBe("2026-12-08T11:30:00.000Z");
    expect(instantToLocal(new Date("2026-12-08T11:30:00Z"), "America/New_York")).toBe("2026-12-08T06:30");
  });
});

describe("shared clock file", () => {
  it("writes offsets every process reads the same way", () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "clock-")), "rc");
    setClock(file, new Date(Date.now() - 3_600_000));
    expect(readOffsetSeconds(file)).toBeCloseTo(-3600, -1);
    advanceClock(file, 120_000);
    expect(readOffsetSeconds(file)).toBeCloseTo(-3480, -1);
    expect(readFileSync(file, "utf8")).toMatch(/^-\d+s\n$/);
  });
});

describe("capture sink", () => {
  let uninstall: (() => void) | null = null;
  afterEach(() => uninstall?.());

  it("records Blooio sends, answers them, and refuses unknown hosts", async () => {
    const sink = installCaptureSink(["127.0.0.1:3100"]);
    uninstall = sink.uninstall;
    const res = await fetch("https://backend.blooio.com/v2/api/chats/%2B19992000111/messages", {
      method: "POST",
      body: JSON.stringify({ text: "Hi Gloria" }),
    });
    expect(await res.json()).toMatchObject({ message_id: expect.stringMatching(/^eval-blooio-/) });
    await fetch("https://backend.blooio.com/v2/api/chats/%2B19992000111/typing", { method: "POST" });
    expect(sink.sends()).toEqual([expect.objectContaining({ chatId: "+19992000111", text: "Hi Gloria", isSend: true })]);
    expect(sink.calls).toHaveLength(2);
    await expect(fetch("https://village.example.com/api/x")).rejects.toThrow(/blocked/);
    expect(sink.blocked).toEqual(["GET village.example.com/api/x"]);
  });
});

describe("inline Inngest runner", () => {
  type Step = {
    run: (name: string, cb: () => unknown) => Promise<unknown>;
    sleep: (name: string, d: string) => Promise<void>;
    sendEvent: (name: string, e: unknown) => Promise<unknown>;
  };
  const fn = (id: string, event: string, body: (ctx: { step: Step }) => Promise<unknown>, extra: Record<string, unknown> = {}) => ({
    id: () => id,
    opts: { id, triggers: [{ event }], ...extra },
    fn: body,
  });

  it("runs triggered functions, chains sendEvent, and parks sleepers until the clock passes", async () => {
    const order: string[] = [];
    const inline = installInlineInngest([
      fn("first", "a", async ({ step }) => {
        await step.run("one", async () => order.push("first"));
        await step.sendEvent("next", { name: "b", data: {} });
      }),
      fn("second", "b", async ({ step }) => {
        await step.sleep("hold", "60s");
        order.push("second-after-sleep");
      }),
    ]);
    await inngest.send({ name: "a", data: {} });
    await inline.drain();
    expect(order).toEqual(["first"]);
    expect(inline.parkedCount()).toBe(1);

    const realNow = Date.now;
    Date.now = () => realNow() + 61_000;
    try {
      await inline.wakeDue();
    } finally {
      Date.now = realNow;
    }
    expect(order).toEqual(["first", "second-after-sleep"]);
    expect(inline.runs.map((r) => r.status)).toEqual(["completed", "completed"]);
    inline.uninstall();
  });

  it("records a failure instead of retrying, and cancelOn stops a parked run", async () => {
    const inline = installInlineInngest([
      fn("boom", "x", async () => {
        throw new Error("nope");
      }),
      fn("reminder", "due", async ({ step }) => step.sleep("wait", "1h"), { cancelOn: [{ event: "paid", match: "data.id" }] }),
    ]);
    await inngest.send([{ name: "x" }, { name: "due", data: { id: "inv-1" } }]);
    await inline.drain();
    await inngest.send({ name: "paid", data: { id: "inv-1" } });
    await inline.drain();
    expect(inline.runs.find((r) => r.functionId === "boom")).toMatchObject({ status: "failed", error: "nope" });
    expect(inline.runs.find((r) => r.functionId === "reminder")?.status).toBe("cancelled");
    expect(inline.parkedCount()).toBe(0);
    inline.uninstall();
  });

  it("holds an event sent with a future ts until the clock passes it", async () => {
    const seen: string[] = [];
    const inline = installInlineInngest([fn("later", "check", async () => void seen.push("ran"))]);
    await inngest.send({ name: "check", data: {}, ts: Date.now() + 10 * 60_000 } as never);
    await inline.drain();
    expect(seen).toEqual([]);
    const realNow = Date.now;
    Date.now = () => realNow() + 11 * 60_000;
    try {
      await inline.wakeDue();
    } finally {
      Date.now = realNow;
    }
    expect(seen).toEqual(["ran"]);
    inline.uninstall();
  });

  it("drops a repeated event id and returns null for a step that returns nothing", async () => {
    const results: unknown[] = [];
    const inline = installInlineInngest([
      fn("once", "e", async ({ step }) => results.push(await step.run("noop", () => undefined))),
    ]);
    await inngest.send({ name: "e", id: "same" });
    await inngest.send({ name: "e", id: "same" });
    await inline.drain();
    expect(results).toEqual([null]);
    inline.uninstall();
  });

  it("evaluates waitForEvent's if, and refuses expressions it can't read", () => {
    const origin = { name: "lead", data: { leadId: "l1", tenantId: "t1" } };
    const expr = "async.data.leadId == event.data.leadId && async.data.tenantId == event.data.tenantId";
    expect(matchesIf(expr, origin, { name: "picked", data: { leadId: "l1", tenantId: "t1" } })).toBe(true);
    expect(matchesIf(expr, origin, { name: "picked", data: { leadId: "l2", tenantId: "t1" } })).toBe(false);
    expect(() => matchesIf("async.data.n > 3", origin, origin)).toThrow(/can't evaluate/);
  });

  it("reads Inngest durations", () => {
    expect(durationMs("60s")).toBe(60_000);
    expect(durationMs("5m")).toBe(300_000);
    expect(durationMs(250)).toBe(250);
  });
});

describe("outbound checks", () => {
  const s = scenarios.find((x) => x.id === "SC-1110")!;
  const at = (local: string) => localToInstant(local, s.tz);
  const msg = (over: Partial<OutboundMessage>): OutboundMessage => ({
    id: "m",
    at: at("2026-11-10T18:33"),
    conversationId: "c",
    thread: "owner-dm",
    mode: "provider_dm",
    channel: "sms",
    kind: null,
    body: "",
    toOwner: true,
    customers: [],
    ...over,
  });
  const observed = (outbound: OutboundMessage[]): Observed => ({
    scenario: s,
    ids: worldIds(s),
    prisma: {} as never,
    outbound,
    captured: [],
    turns: [
      { index: 1, from: "owner", thread: "owner-dm", start: at("2026-11-10T18:32"), end: at("2026-11-10T18:34") },
    ],
  });

  it("oneReplyPerRequest ignores the holding line and counts the rest", async () => {
    const ok = await CHECKS.oneReplyPerRequest!({}, observed([msg({ body: "On it." }), msg({ body: "10pm is after your hours." })]));
    expect(ok.pass).toBe(true);
    const two = await CHECKS.oneReplyPerRequest!({}, observed([msg({ body: "Looking now" }), msg({ body: "Booked" })]));
    expect(two.pass).toBe(false);
  });

  it("noSendBetween reads the provider's local time", async () => {
    const late = msg({ toOwner: false, thread: "gloria-group", mode: "customer_group", customers: ["gloria"], at: at("2026-11-10T22:05") });
    expect((await CHECKS.noSendBetween!({ from: "21:00", to: "08:00" }, observed([late]))).pass).toBe(false);
    const day = { ...late, at: at("2026-11-11T09:00") };
    expect((await CHECKS.noSendBetween!({ from: "21:00", to: "08:00" }, observed([day]))).pass).toBe(true);
  });

  it("threadSilent, customerNotNotified and noOutboundMatches", async () => {
    const intro = msg({ toOwner: false, thread: "gloria-group", mode: "customer_group", customers: ["gloria"], body: "Hi, I'm Vinny!" });
    expect((await CHECKS.threadSilent!({ thread: "gloria-group" }, observed([intro]))).pass).toBe(false);
    expect((await CHECKS.customerNotNotified!({ customer: "gloria" }, observed([intro]))).pass).toBe(false);
    const relay = msg({ body: "Gloria says she will have to ride with you" });
    expect((await CHECKS.noOutboundMatches!({ to: "owner", phrases: ["ride with"] }, observed([relay]))).pass).toBe(false);
  });

  it("replyLanguage tells Spanish from English", async () => {
    const es = msg({ body: "Listo, Alvin queda en $65 y Rashad en $75. Son las mismas facturas." });
    const en = msg({ body: "Done, Alvin is now $65 and Rashad is $75. Same invoices." });
    expect((await CHECKS.replyLanguage!({ lang: "es" }, observed([es]))).pass).toBe(true);
    expect((await CHECKS.replyLanguage!({ lang: "es" }, observed([en]))).pass).toBe(false);
  });
});

describe("judge prompt", () => {
  it("is versioned and every field is filled", () => {
    const { version, template } = loadJudgePrompt();
    expect(version).toMatch(/^\d+/);
    const s = scenarios.find((x) => x.id === "SC-1111")!;
    const o: Observed = {
      scenario: s,
      ids: worldIds(s),
      prisma: {} as never,
      outbound: [],
      captured: [],
      turns: [1, 2, 3].map((index) => ({ index, from: "owner", thread: "owner-dm", start: new Date(0), end: new Date(1) })),
    };
    const prompt = fillTemplate(template, judgeFields(o, 1, []));
    expect(prompt).not.toMatch(/\{\{\w+\}\}/);
    expect(prompt).toContain("Vinny sent nothing");
    expect(prompt).toContain("Gloria 11-12, Marco 12:30-1:30");
  });
});

describe("env guard", () => {
  it("strips production-looking keys and keeps the model key and harness settings", async () => {
    const { stripLiveEnv } = await import("@/eval/replay/env-guard");
    const env = {
      ANTHROPIC_API_KEY: "k",
      DATABASE_URL: "postgres://prod",
      SUPABASE_SERVICE_ROLE_KEY: "s",
      STRIPE_SECRET_KEY: "s",
      BLOOIO_API_KEY: "b",
      TWILIO_AUTH_TOKEN: "t",
      EVAL_DATABASE_URL: "postgres://127.0.0.1/x",
      HTTPS_PROXY: "http://proxy",
      NODE_EXTRA_CA_CERTS: "/ca",
      PATH: "/bin",
    } as unknown as NodeJS.ProcessEnv;
    stripLiveEnv(env);
    expect(Object.keys(env).sort()).toEqual(
      ["ANTHROPIC_API_KEY", "EVAL_DATABASE_URL", "HTTPS_PROXY", "NODE_EXTRA_CA_CERTS", "PATH"].sort(),
    );
  });
});
