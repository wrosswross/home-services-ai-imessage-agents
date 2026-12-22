// Replays one scenario: freeze the clock, build the world, send each turn the
// way Blooio's webhook would, let time pass where the scenario waits, then
// check the records and outbound messages and judge the replies.

import { Prisma, type PrismaClient } from "@prisma/client";

import { inngestFunctions } from "@/inngest/functions";
import { inngest } from "@/lib/inngest";
import { resolveContext } from "@/lib/resolver";

import { loadOutbound, runChecks, type Observed, type TurnWindow } from "./assertions";
import type { CaptureSink } from "./capture";
import { advanceClock, setClock } from "./clock";
import { EVAL_VILLAGE_NUMBER } from "./constants";
import { installInlineInngest } from "./inline-inngest";
import { judgeReplies } from "./judge";
import type { ScenarioReport } from "./report";
import type { Scenario } from "./scenario";
import { instantToLocal, localToInstant } from "./time";
import { buildWorldRows, worldIds } from "./world";
import { insertRows, resetEvalDatabase } from "./world-db";

/** Comms crons that act on time passing. Others (digests, sweeps) would add unrelated owner texts. */
const COMMS_CRONS = ["process-outbound-queue"];
/** Village crons that send customer messages through comms. */
const VILLAGE_CRONS = ["/api/cron/job-starts-soon"];
const DEFAULT_GAP_MS = 2 * 60_000;

export async function replayScenario(opts: {
  scenario: Scenario;
  prisma: PrismaClient;
  sink: CaptureSink;
  clockFile: string;
  villageUrl: string;
  cronSecret: string;
  judge: boolean;
  seedOnly: boolean;
  judgeRuns?: number;
  setDrainHook: (fn: (() => Promise<void>) | null) => void;
}): Promise<ScenarioReport> {
  const { scenario: s, prisma, sink } = opts;
  const started = Date.now();
  const ids = worldIds(s);
  const capturedBefore = sink.calls.length;
  const blockedBefore = sink.blocked.length;
  const report: ScenarioReport = {
    id: s.id,
    title: s.title,
    pass: false,
    checks: [],
    replies: [],
    judged: false,
    transcript: [],
    failedFunctions: [],
    blockedHosts: [],
    captured: [],
    outbound: [],
    durationMs: 0,
  };

  setClock(opts.clockFile, localToInstant(s.clock, s.tz));
  await resetEvalDatabase(prisma);
  await insertRows(prisma, buildWorldRows(s));
  if (opts.seedOnly) {
    report.pass = true;
    report.durationMs = Date.now() - started;
    return report;
  }

  const inline = installInlineInngest(inngestFunctions);
  opts.setDrainHook(() => inline.drain());
  const turns: TurnWindow[] = [];
  const owner = s.seed.provider.owner;
  const phoneOf = (from: string) => (from === "owner" ? owner.phone : s.seed.customers.find((c) => c.key === from)!.phone!);
  const label = (from: string) => (from === "owner" ? `${owner.firstName} (owner)` : s.seed.customers.find((c) => c.key === from)?.name ?? from);
  let textIndex = 0;
  let open: TurnWindow | null = null;
  const closeTurn = () => {
    if (open) open.end = new Date();
    open = null;
  };

  const tick = async (repeats: number) => {
    await inline.wakeDue();
    for (let r = 0; r < repeats; r++) {
      for (const id of COMMS_CRONS) await inline.runCron(id);
      for (const route of VILLAGE_CRONS) {
        await fetch(`${opts.villageUrl}${route}`, { headers: { authorization: `Bearer ${opts.cronSecret}` } }).catch(
          (err: unknown) => report.failedFunctions.push({ functionId: `village${route}`, event: "cron", error: String(err) }),
        );
        await inline.drain();
      }
    }
  };

  try {
    for (const turn of s.turns) {
      if ("text" in turn) {
        closeTurn();
        if (turn.at) {
          const at = localToInstant(turn.at, s.tz);
          if (at.getTime() < Date.now() - 1000) throw new Error(`turn at ${turn.at} is before the clock`);
          setClock(opts.clockFile, at);
        } else {
          advanceClock(opts.clockFile, DEFAULT_GAP_MS);
        }
        await inline.wakeDue();
        textIndex += 1;
        const thread = s.seed.threads.find((t) => t.key === turn.thread)!;
        const isGroup = thread.mode === "customer_group";
        open = { index: textIndex, from: turn.from, thread: turn.thread, start: new Date(), end: new Date() };
        turns.push(open);
        report.transcript.push({ at: instantToLocal(new Date(), s.tz), who: `${label(turn.from)} in ${turn.thread}`, text: turn.text });
        const now = new Date().toISOString();
        await inngest.send({
          name: "comms/inbound.sms",
          data: {
            messageSid: `eval-${s.id}-${textIndex}`,
            from: phoneOf(turn.from),
            to: EVAL_VILLAGE_NUMBER,
            body: turn.text,
            attachmentUrls: [],
            isGroup,
            groupId: isGroup ? ids.groupIds[thread.key] : null,
            participants: isGroup
              ? [
                  { identifier: owner.phone, name: `${owner.firstName} ${owner.lastName}` },
                  ...thread.customers.map((k) => {
                    const c = s.seed.customers.find((x) => x.key === k)!;
                    return { identifier: c.phone, name: c.name };
                  }),
                ]
              : [],
            receivedAt: now,
            webhookAt: now,
            protocol: "imessage",
          },
        });
        await inline.drain();
        // The turn's window runs until the next step starts.
        open.end = new Date(Date.now() + 1);
      } else if ("waitMinutes" in turn) {
        closeTurn();
        let left = turn.waitMinutes;
        while (left > 0) {
          const step = Math.min(left, turn.tickEveryMinutes);
          advanceClock(opts.clockFile, step * 60_000);
          left -= step;
          await tick(turn.cronRepeats);
        }
      } else if ("advanceTo" in turn) {
        closeTurn();
        setClock(opts.clockFile, localToInstant(turn.advanceTo, s.tz));
      } else {
        closeTurn();
        const rows = await prisma.$queryRaw<Array<{ token: string }>>(Prisma.sql`
          SELECT token FROM public.invoices
          WHERE provider_profile_id = ${ids.tenantId}::uuid AND invoice_number = ${turn.openInvoice}
        `);
        if (!rows[0]) throw new Error(`no invoice ${turn.openInvoice} to open`);
        // A phone that isn't the owner's: no session cookie, no ?preview=1.
        const res = await fetch(`${opts.villageUrl}/api/invoices/public/${rows[0].token}`, {
          headers: { "user-agent": "Mozilla/5.0 (Linux; Android 14) Mobile" },
        });
        report.transcript.push({ at: instantToLocal(new Date(), s.tz), who: "someone else", text: `opened ${turn.openInvoice} (${res.status})` });
        await inline.drain();
      }
    }
    closeTurn();
    await inline.wakeDue();

    const outbound = await loadOutbound(prisma, s, ids);
    const observed: Observed = {
      scenario: s,
      ids,
      prisma,
      outbound,
      captured: sink.calls.slice(capturedBefore),
      turns,
    };
    report.outbound = outbound;
    report.captured = observed.captured;
    for (const m of outbound) {
      const to = m.toOwner ? "owner" : m.customers.join(", ") || m.thread || "customer";
      report.transcript.push({ at: instantToLocal(m.at, s.tz), who: `Vinny to ${to}${m.thread ? ` in ${m.thread}` : ""}`, text: m.body });
    }
    report.transcript.sort((a, b) => a.at.localeCompare(b.at));
    report.checks = await runChecks([...s.expect.db, ...s.expect.outbound], observed);

    if (opts.judge && s.expect.replies.length > 0) {
      // The judge's token use is booked to the scenario's owner, through the
      // resolver like any inbound, never a hand-built context.
      const ctx = await resolveContext({
        channel: "sms",
        fromPhoneE164: owner.phone,
        toPhoneE164: EVAL_VILLAGE_NUMBER,
        blooioMessageSid: `eval-${s.id}-judge`,
        blooioConversationSid: `${owner.phone}_${EVAL_VILLAGE_NUMBER}`,
        body: "",
        receivedAt: new Date(),
      });
      if (!ctx) throw new Error("could not resolve the owner's context for the judge");
      report.replies = await judgeReplies(observed, report.checks, ctx, opts.judgeRuns);
      report.judged = true;
    }
    // A crashed run sends nothing, which would pass every "stayed quiet"
    // check, so a failed background function or a blocked call fails the scenario.
    const crashed = inline.runs.some((r) => r.status === "failed");
    const escaped = sink.blocked.length > blockedBefore;
    report.pass = !crashed && !escaped && report.checks.every((c) => c.pass) && report.replies.every((r) => r.pass);
  } catch (err) {
    report.harnessError = err instanceof Error ? err.message : String(err);
    report.pass = false;
  } finally {
    report.failedFunctions.push(
      ...inline.runs.filter((r) => r.status === "failed").map((r) => ({ functionId: r.functionId, event: r.event, error: r.error })),
    );
    report.blockedHosts = sink.blocked.slice(blockedBefore);
    inline.uninstall();
    opts.setDrainHook(null);
    report.durationMs = Date.now() - started;
  }
  return report;
}
