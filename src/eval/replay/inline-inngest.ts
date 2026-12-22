// The real background work runs inside the replay. inngest.send is
// replaced with a queue, and each event runs the functions it triggers with
// step tools that execute right away. Time-based behavior waits for the
// scenario's clock: a sleep (the gateway's one-minute hold, a quiet-hours
// deferral) parks the run, and an event sent with a future `ts` (the group
// policy's ten-minute "still unanswered?" check) waits, until a wait step
// moves the clock past it. So "cancel" sent during the hold lands inside the
// window, as it would in production.
//
// Not emulated: retries (a failure is recorded and fails the scenario),
// concurrency, throttling and debounce (each event runs once, in order).

import { inngest } from "@/lib/inngest";

type InngestEvent = { name: string; data?: Record<string, unknown>; id?: string; ts?: number };

type Trigger = { event?: string; cron?: string };
type CancelOn = { event: string; match?: string; if?: string };

/** What the harness needs from an InngestFunction (fields from inngest v3). */
type FunctionLike = {
  opts: { id: string; triggers?: Trigger[]; cancelOn?: CancelOn[] };
  fn: (ctx: Record<string, unknown>) => Promise<unknown>;
};

export type RunRecord = {
  functionId: string;
  event: string;
  status: "running" | "parked" | "completed" | "failed" | "cancelled";
  error?: string;
  steps: string[];
};

type Waiter = { event: string; match?: string; expr?: string; origin: InngestEvent };

type Parked = {
  run: RunRecord;
  dueAt: number;
  waitFor?: Waiter;
  resume: (value: unknown) => void;
  cancel: () => void;
};

type LiveRun = { record: RunRecord; origin: InngestEvent; cancelOn: CancelOn[]; cancelRequested: boolean };

class RunCancelled extends Error {}

const DURATION = /^(\d+)\s*(ms|s|m|h|d)$/;
const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
const SETTLE_LIMIT_MS = 15 * 60_000;

/** "30s", "5m", "2h" or a millisecond number. */
export function durationMs(value: string | number): number {
  if (typeof value === "number") return value;
  const m = DURATION.exec(value.trim());
  if (!m) throw new Error(`unsupported duration "${value}"`);
  return Number(m[1]) * UNIT_MS[m[2]!]!;
}

const get = (obj: unknown, dotted: string): unknown =>
  dotted.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);

/**
 * Inngest's `if` for waitForEvent and cancelOn, limited to what this repo
 * uses: `a.b == c.d` comparisons joined by `&&`, where `event` is the run's
 * own event and `async` the incoming one. Anything else throws, so a new
 * expression can't silently match everything.
 */
export function matchesIf(expr: string, origin: InngestEvent, incoming: InngestEvent): boolean {
  return expr.split("&&").every((clause) => {
    const m = /^\s*((?:event|async)(?:\.\w+)+)\s*==\s*((?:event|async)(?:\.\w+)+)\s*$/.exec(clause);
    if (!m) throw new Error(`inline Inngest can't evaluate "${clause.trim()}"`);
    const read = (path: string) => get(path.startsWith("event.") ? origin : incoming, path.slice(path.indexOf(".") + 1));
    return read(m[1]!) === read(m[2]!);
  });
}

const waiterMatches = (w: Waiter, e: InngestEvent) =>
  w.event === e.name &&
  (!w.match || get(e, w.match) === get(w.origin, w.match)) &&
  (!w.expr || matchesIf(w.expr, w.origin, e));

/** A step result crosses a JSON boundary in real Inngest: Dates become strings, undefined becomes null. */
const serialize = (value: unknown): unknown => (value === undefined ? null : JSON.parse(JSON.stringify(value)));

export type InlineInngest = {
  runs: RunRecord[];
  events: InngestEvent[];
  /** Runs queued events until nothing is left but parked runs and future events. */
  drain: () => Promise<void>;
  /** Releases events and wakes runs due by now, then drains. */
  wakeDue: () => Promise<void>;
  /** Runs one cron-triggered function once. */
  runCron: (functionId: string) => Promise<void>;
  parkedCount: () => number;
  uninstall: () => void;
};

export function installInlineInngest(functions: unknown[]): InlineInngest {
  const fns = functions as FunctionLike[];
  const queue: InngestEvent[] = [];
  const scheduled: InngestEvent[] = [];
  const events: InngestEvent[] = [];
  const runs: RunRecord[] = [];
  const live = new Map<RunRecord, LiveRun>();
  const parked: Parked[] = [];
  const seenIds = new Set<string>();
  let seq = 0;

  const deliver = (event: InngestEvent) => {
    queue.push(event);
    for (const p of [...parked]) {
      if (p.waitFor && waiterMatches(p.waitFor, event)) {
        parked.splice(parked.indexOf(p), 1);
        p.resume(event);
      }
    }
    for (const l of live.values()) {
      if (l.cancelRequested) continue;
      const hit = l.cancelOn.some((c) => waiterMatches({ event: c.event, match: c.match, expr: c.if, origin: l.origin }, event));
      if (!hit) continue;
      l.cancelRequested = true;
      const p = parked.find((x) => x.run === l.record);
      if (p) {
        parked.splice(parked.indexOf(p), 1);
        p.cancel();
      }
    }
  };

  const enqueue = (payload: InngestEvent | InngestEvent[]) => {
    const list = Array.isArray(payload) ? payload : [payload];
    const ids: string[] = [];
    for (const e of list) {
      seq += 1;
      const id = e.id ?? `eval-evt-${seq}`;
      ids.push(id);
      // Inngest drops a second event with the same id.
      if (e.id && seenIds.has(e.id)) continue;
      seenIds.add(id);
      const now = Date.now();
      const event = { ...e, data: e.data ?? {}, id, ts: e.ts && e.ts > now ? e.ts : now };
      events.push(event);
      if (event.ts > now) scheduled.push(event);
      else deliver(event);
    }
    return { ids };
  };

  const originalSend = inngest.send.bind(inngest);
  (inngest as unknown as { send: unknown }).send = async (payload: InngestEvent | InngestEvent[]) => enqueue(payload);

  const start = (fn: FunctionLike, event: InngestEvent) => {
    const record: RunRecord = { functionId: fn.opts.id, event: event.name, status: "running", steps: [] };
    runs.push(record);
    const state: LiveRun = { record, origin: event, cancelOn: fn.opts.cancelOn ?? [], cancelRequested: false };
    live.set(record, state);
    const checkCancelled = () => {
      if (state.cancelRequested) throw new RunCancelled();
    };

    const park = (dueAt: number, waitFor?: Waiter) =>
      new Promise<unknown>((resolve, reject) => {
        record.status = "parked";
        parked.push({
          run: record,
          dueAt,
          waitFor,
          resume: (value) => {
            record.status = "running";
            resolve(value);
          },
          cancel: () => {
            record.status = "cancelled";
            reject(new RunCancelled());
          },
        });
      });

    const step = {
      run: async (name: string, cb: () => unknown) => {
        checkCancelled();
        record.steps.push(name);
        return serialize(await cb());
      },
      sleep: async (name: string, duration: string | number) => {
        checkCancelled();
        record.steps.push(`sleep:${name}`);
        await park(Date.now() + durationMs(duration));
      },
      sleepUntil: async (name: string, until: Date | string | number) => {
        checkCancelled();
        record.steps.push(`sleepUntil:${name}`);
        await park(new Date(until).getTime());
      },
      waitForEvent: async (
        name: string,
        opts: { event: string; timeout: string | number; match?: string; if?: string },
      ) => {
        checkCancelled();
        record.steps.push(`waitForEvent:${name}`);
        const got = await park(Date.now() + durationMs(opts.timeout), {
          event: opts.event,
          match: opts.match,
          expr: opts.if,
          origin: event,
        });
        return got ?? null;
      },
      sendEvent: async (name: string, payload: InngestEvent | InngestEvent[]) => {
        checkCancelled();
        record.steps.push(`sendEvent:${name}`);
        return enqueue(payload);
      },
    };

    const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
    void fn
      .fn({ event, events: [event], step, attempt: 0, runId: `eval-run-${runs.length}`, logger })
      .then(
        () => {
          record.status = "completed";
        },
        (err: unknown) => {
          if (err instanceof RunCancelled) {
            record.status = "cancelled";
            return;
          }
          record.status = "failed";
          record.error = err instanceof Error ? err.message : String(err);
        },
      )
      .finally(() => live.delete(record));
  };

  const busy = () => runs.some((r) => r.status === "running");

  const drain = async () => {
    const deadline = performance.now() + SETTLE_LIMIT_MS;
    for (;;) {
      const next = queue.shift();
      if (next) {
        for (const fn of fns) {
          if ((fn.opts.triggers ?? []).some((t) => t.event === next.name)) start(fn, next);
        }
        continue;
      }
      if (!busy()) return;
      if (performance.now() > deadline) throw new Error("inline Inngest runs did not settle in 15 minutes");
      await new Promise((r) => setTimeout(r, 25));
    }
  };

  const wakeDue = async () => {
    const now = Date.now();
    for (const e of scheduled.filter((x) => (x.ts ?? 0) <= now).sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0))) {
      scheduled.splice(scheduled.indexOf(e), 1);
      deliver(e);
    }
    for (const p of parked.filter((x) => x.dueAt <= now).sort((a, b) => a.dueAt - b.dueAt)) {
      parked.splice(parked.indexOf(p), 1);
      p.resume(null);
    }
    await drain();
  };

  const runCron = async (functionId: string) => {
    const fn = fns.find((f) => f.opts.id === functionId);
    if (!fn) throw new Error(`no Inngest function ${functionId}`);
    start(fn, { name: "inngest/scheduled.timer", data: {}, id: `eval-cron-${++seq}`, ts: Date.now() });
    await drain();
  };

  return {
    runs,
    events,
    drain,
    wakeDue,
    runCron,
    parkedCount: () => parked.length,
    uninstall: () => {
      (inngest as unknown as { send: unknown }).send = originalSend;
    },
  };
}
