// Replays each scenario in evals/scenarios against the real agent
// loop, model and tools. Start it with evals/run.sh (it sets up the shared
// fake clock); see evals/README.md.
//
//   evals/run.sh                     every scenario, judged
//   evals/run.sh --scenario SC-1111  one scenario
//   evals/run.sh --no-judge          checks only
//   evals/run.sh --seed-only         validate and seed each world, no turns
//
// Order matters below: env first, then the capture sink, and only then the
// app modules (dynamic imports), so nothing captures a live key or the real
// fetch before the sink is in place.

import { execSync } from "node:child_process";
import path from "node:path";
import { parseArgs } from "node:util";

import { buildQaAllowlistedEnv } from "@/qa/allowlisted-env";
import { assertSafeQaDatabaseUrl } from "@/qa/database-url-safety";

import { installCaptureSink } from "./capture";
import { stripLiveEnv } from "./env-guard";
import { assertUnderFakeClock, faketimeEnv, readOffsetSeconds } from "./clock";
import { loadScenarios } from "./scenario";
import { EVAL_VILLAGE_NUMBER } from "./constants";

const EVAL_SECRET = "village-comms-eval-internal-secret-32b";
const CRON_SECRET = "village-eval-cron-secret";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      scenario: { type: "string", multiple: true },
      "no-judge": { type: "boolean", default: false },
      "seed-only": { type: "boolean", default: false },
      runs: { type: "string" },
    },
  });

  const databaseUrl = process.env.EVAL_DATABASE_URL ?? "";
  assertSafeQaDatabaseUrl(databaseUrl);
  const clockFile = process.env.EVAL_CLOCK_FILE ?? "/tmp/vinny-evals/faketime.rc";
  assertUnderFakeClock(clockFile);
  const villageDir = path.resolve(process.env.VILLAGE_DIR ?? process.cwd());
  const villagePort = Number(process.env.EVAL_VILLAGE_PORT ?? 3100);
  const commsPort = Number(process.env.EVAL_COMMS_PORT ?? 3201);
  const externalVillage = Boolean(process.env.VILLAGE_EVAL_URL);
  const villageUrl = process.env.VILLAGE_EVAL_URL ?? `http://127.0.0.1:${villagePort}`;
  const commsUrl = `http://127.0.0.1:${commsPort}`;

  const scenarios = loadScenarios().filter((s) => !values.scenario?.length || values.scenario.includes(s.id));
  if (scenarios.length === 0) throw new Error("no scenarios matched");

  const modelKey = process.env.ANTHROPIC_API_KEY?.trim() ?? "";
  if (!values["seed-only"] && modelKey.length < 10) {
    throw new Error(
      "ANTHROPIC_API_KEY is not set. Replays run the real model; use --seed-only to check the scenarios and seeding without it.",
    );
  }

  const removed = stripLiveEnv(process.env);
  if (removed.length) console.info(`[replay] cleared ${removed.length} credential-like env vars for the run`);
  Object.assign(process.env, buildQaAllowlistedEnv({ databaseUrl, secret: EVAL_SECRET }), {
    APP_URL: commsUrl,
    COMMS_API_URL: commsUrl,
    VILLAGE_APP_URL: villageUrl,
    BLOOIO_DEFAULT_NUMBER: EVAL_VILLAGE_NUMBER,
    // Keys so the Blooio and AgentMail clients build real requests; the
    // capture sink answers them, so nothing leaves this process.
    BLOOIO_API_KEY: "eval-blooio-key-not-real",
    AGENTMAIL_API_KEY: "eval-agentmail-key-not-real",
  });
  // EVAL_MODE swaps every send for a stub that never reaches the transport.
  // The replay wants the real delivery code, caught by the sink instead.
  delete process.env.EVAL_MODE;
  delete process.env.QA_AGENTMAIL_LIVE;

  const villageHost = new URL(villageUrl).host;
  const sink = installCaptureSink(["api.anthropic.com", villageHost, new URL(commsUrl).host]);

  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } }, log: ["error"] });
  const { replayScenario } = await import("./replay-scenario");
  const { writeRunReport } = await import("./report");
  const { loadJudgePrompt } = await import("./judge");
  const { startCommsHttp } = await import("./comms-http");
  const { startVillageServer } = await import("./village-server");

  const drainHook: { current: (() => Promise<void>) | null } = { current: null };
  const commsHttp = await startCommsHttp({
    appDir: path.join(process.cwd(), "src", "app"),
    port: commsPort,
    afterRequest: async () => drainHook.current?.(),
  });

  let village: Awaited<ReturnType<typeof startVillageServer>> | null = null;
  try {
    if (!externalVillage) {
      const lib = (process.env.LD_PRELOAD ?? "").split(/[:\s]/).find((p) => p.includes("libfaketime")) ?? "";
      console.info(`[replay] starting Village from ${villageDir}`);
      village = await startVillageServer({
        villageDir,
        port: villagePort,
        databaseUrl,
        commsUrl,
        internalSecret: EVAL_SECRET,
        cronSecret: CRON_SECRET,
        faketime: faketimeEnv(clockFile, lib),
      });
    }

    // Real time, not the scenario clock, so report folders sort by when they ran.
    const realNow = () => new Date(Date.now() - readOffsetSeconds(clockFile) * 1000);
    const startedAt = realNow().toISOString();
    const runId = startedAt.replace(/[:.]/g, "-");
    const reports = [];
    for (const scenario of scenarios) {
      console.info(`[replay] ${scenario.id}: ${scenario.title}`);
      const report = await replayScenario({
        scenario,
        prisma,
        sink,
        clockFile,
        villageUrl,
        cronSecret: CRON_SECRET,
        judge: !values["no-judge"] && !values["seed-only"],
        seedOnly: values["seed-only"] ?? false,
        judgeRuns: values.runs ? Number(values.runs) : undefined,
        setDrainHook: (fn) => (drainHook.current = fn),
      });
      const outcome = report.harnessError
        ? `harness error: ${report.harnessError}`
        : values["seed-only"]
          ? "seeded"
          : report.pass
            ? "pass"
            : "FAIL";
      console.info(`[replay] ${scenario.id}: ${outcome}`);
      reports.push(report);
    }
    let gitSha: string | null = null;
    try {
      gitSha = execSync("git rev-parse HEAD", { encoding: "utf8" }).trim();
    } catch {
      gitSha = null;
    }
    const run = {
      runId,
      startedAt,
      gitSha,
      judgeVersion: loadJudgePrompt().version,
      scenarios: reports,
      pass: reports.every((r) => r.pass),
    };
    const dir = writeRunReport(run);
    const summary = values["seed-only"]
      ? `${reports.filter((r) => r.pass).length}/${reports.length} worlds seeded`
      : `${reports.filter((r) => r.pass).length}/${reports.length} passed`;
    console.info(`[replay] ${summary}. Report: ${dir}/report.md`);
    process.exitCode = run.pass ? 0 : 1;
  } finally {
    village?.stop();
    await commsHttp.close();
    await prisma.$disconnect();
    sink.uninstall();
  }
}

main().catch((err: unknown) => {
  console.error(`[replay] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(2);
});
