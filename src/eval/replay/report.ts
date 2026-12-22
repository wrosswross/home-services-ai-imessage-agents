// Writes a replay run as JSON (for CI and the daily check-in) and Markdown
// (for people), under evals/reports/<run id>/. Reports are not committed.

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { CheckResult, OutboundMessage } from "./assertions";
import type { CapturedCall } from "./capture";
import type { RunRecord } from "./inline-inngest";
import type { ReplyVerdict } from "./judge";

export type ScenarioReport = {
  id: string;
  title: string;
  pass: boolean;
  /** Set when the replay itself broke (not a Vinny failure). */
  harnessError?: string;
  checks: CheckResult[];
  replies: ReplyVerdict[];
  judged: boolean;
  transcript: Array<{ at: string; who: string; text: string }>;
  failedFunctions: Array<Pick<RunRecord, "functionId" | "event" | "error">>;
  blockedHosts: string[];
  captured: CapturedCall[];
  outbound: OutboundMessage[];
  durationMs: number;
};

export type RunReport = {
  runId: string;
  startedAt: string;
  gitSha: string | null;
  judgeVersion: string;
  scenarios: ScenarioReport[];
  pass: boolean;
};

export function writeRunReport(report: RunReport, root: string = path.join(process.cwd(), "evals", "reports")): string {
  const dir = path.join(root, report.runId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "report.json"), JSON.stringify(report, null, 2));
  writeFileSync(path.join(dir, "report.md"), renderMarkdown(report));
  return dir;
}

export function renderMarkdown(r: RunReport): string {
  const lines: string[] = [
    `# Vinny replay ${r.runId}`,
    "",
    `Started ${r.startedAt}${r.gitSha ? ` at ${r.gitSha.slice(0, 8)}` : ""}. Judge prompt v${r.judgeVersion}.`,
    "",
    "| Scenario | Result | Checks | Replies |",
    "|---|---|---|---|",
    ...r.scenarios.map((s) => {
      const checks = `${s.checks.filter((c) => c.pass).length}/${s.checks.length}`;
      const replies = s.judged ? `${s.replies.filter((v) => v.pass).length}/${s.replies.length}` : "not judged";
      const result = s.harnessError ? "harness error" : s.pass ? "pass" : "FAIL";
      return `| ${s.id} ${s.title} | ${result} | ${checks} | ${replies} |`;
    }),
    "",
  ];
  for (const s of r.scenarios) {
    lines.push(`## ${s.id}: ${s.title}`, "");
    if (s.harnessError) lines.push(`Harness error: ${s.harnessError}`, "");
    for (const c of s.checks) lines.push(`- ${c.pass ? "pass" : "**FAIL**"} ${c.check}${c.why ? ` (${c.why})` : ""}: ${c.detail}`);
    for (const v of s.replies) {
      lines.push(
        `- ${v.pass ? "pass" : "**FAIL**"} reply to turn ${v.turn}: scores ${v.grades.map((g) => g.score).join(", ")}`,
        `  - target: ${v.target}`,
        ...v.grades.map((g) => `  - judge: ${g.reason}${g.principlesBroken.length ? ` (${g.principlesBroken.join(", ")})` : ""}`),
      );
    }
    if (s.failedFunctions.length) {
      lines.push("", "Background functions that failed:");
      for (const f of s.failedFunctions) lines.push(`- ${f.functionId} on ${f.event}: ${f.error}`);
    }
    if (s.blockedHosts.length) lines.push("", `Blocked outbound calls: ${[...new Set(s.blockedHosts)].join(", ")}`);
    lines.push("", "Transcript:", "", "```");
    for (const t of s.transcript) lines.push(`[${t.at}] ${t.who}: ${t.text}`);
    lines.push("```", "");
  }
  return lines.join("\n");
}
