// Grades each target reply with the versioned prompt in
// evals/judge.md. Three runs; a reply passes at 4+ in 2 of them.

import { readFileSync } from "node:fs";
import path from "node:path";

import { callClaude, CLAUDE_OPUS } from "@/lib/claude";
import type { Ctx } from "@/lib/resolver";

import type { CheckResult, Observed, OutboundMessage } from "./assertions";
import { instantToLocal } from "./time";

export const JUDGE_RUNS = 3;
export const PASS_SCORE = 4;
export const PASS_RUNS = 2;

export type Grade = { score: number; reason: string; principlesBroken: string[] };
export type ReplyVerdict = {
  turn: number;
  target: string;
  actual: string;
  grades: Grade[];
  pass: boolean;
};

/** The prompt between the two `---` lines of evals/judge.md, plus its version. */
export function loadJudgePrompt(repoRoot: string = process.cwd()): { version: string; template: string } {
  const raw = readFileSync(path.join(repoRoot, "evals", "judge.md"), "utf8");
  const version = /^Version:\s*(.+)$/m.exec(raw)?.[1]?.trim() ?? "unknown";
  const parts = raw.split(/^---$/m);
  if (parts.length < 3) throw new Error("evals/judge.md must hold the prompt between two --- lines");
  return { version, template: parts[1]!.trim() };
}

export function fillTemplate(template: string, fields: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, k: string) => {
    if (!(k in fields)) throw new Error(`judge prompt field {{${k}}} has no value`);
    return fields[k]!;
  });
}

const who = (m: OutboundMessage, o: Observed) =>
  m.toOwner
    ? `to the owner (their own thread)`
    : `to ${m.customers.map((c) => o.scenario.seed.customers.find((x) => x.key === c)?.name ?? c).join(", ") || "a customer"}${m.mode === "customer_group" ? " (group text the owner also sees)" : ""}`;

/** Fields for one target reply. */
export function judgeFields(o: Observed, turnIndex: number, checks: CheckResult[]): Record<string, string> {
  const s = o.scenario;
  const turn = o.turns.find((t) => t.index === turnIndex);
  if (!turn) throw new Error(`no turn ${turnIndex}`);
  const textTurns = s.turns.filter((t): t is Extract<typeof t, { text: string }> => "text" in t);
  const request = textTurns[turnIndex - 1]!;
  const name = (from: string) =>
    from === "owner" ? `${s.seed.provider.owner.firstName} (owner)` : from === "vinny" ? "Vinny" : s.seed.customers.find((c) => c.key === from)?.name ?? from;

  const history: string[] = [];
  for (const t of s.seed.threads) for (const m of t.history) history.push(`[${m.at}] ${t.key}: ${name(m.from)}: ${m.text}`);
  textTurns.slice(0, turnIndex - 1).forEach((t, i) => {
    history.push(`[turn ${i + 1}] ${t.thread}: ${name(t.from)}: ${t.text}`);
    const prior = o.turns.find((x) => x.index === i + 1);
    if (prior) {
      for (const m of o.outbound.filter((m) => m.at >= prior.start && m.at < prior.end)) {
        history.push(`[turn ${i + 1}] Vinny ${who(m, o)}: ${m.body}`);
      }
    }
  });

  const sent = o.outbound.filter((m) => m.at >= turn.start && m.at < turn.end);
  const target = s.expect.replies.find((r) => r.turn === turnIndex)!;
  return {
    title: s.title,
    evidence: s.evidence,
    business: s.seed.provider.businessName,
    owner: `${s.seed.provider.owner.firstName} ${s.seed.provider.owner.lastName}`,
    tz: s.tz,
    history: history.join("\n") || "(nothing before this)",
    sender: name(request.from),
    thread: request.thread,
    request: request.text,
    actual: sent.length
      ? sent.map((m) => `- [${instantToLocal(m.at, s.tz)}] ${who(m, o)}: ${m.body}`).join("\n")
      : "(Vinny sent nothing)",
    facts: checks.map((c) => `- ${c.pass ? "OK" : "NOT MET"} ${c.check}${c.why ? ` (${c.why})` : ""}: ${c.detail}`).join("\n"),
    target: target.target,
    notes: target.notes ? `Note: ${target.notes}` : "",
  };
}

const GRADE_TOOL = {
  name: "grade",
  description: "Record the grade for this reply.",
  input_schema: {
    type: "object" as const,
    properties: {
      score: { type: "integer", minimum: 1, maximum: 5 },
      reason: { type: "string", description: "One or two sentences on what decided the score." },
      principles_broken: { type: "array", items: { type: "string", pattern: "^P[1-8]$" } },
    },
    required: ["score", "reason", "principles_broken"],
  },
};

async function gradeOnce(prompt: string, ctx: Ctx): Promise<Grade> {
  const result = await callClaude({
    model: CLAUDE_OPUS,
    system: "You grade replies from a texting assistant against a target and a fixed rubric. Be strict and consistent.",
    messages: [{ role: "user", content: prompt }],
    tools: [GRADE_TOOL],
    toolChoice: { type: "tool", name: "grade" },
    ctx,
    purpose: "classifier",
    // Opus always thinks, and thinking counts against this cap.
    maxTokens: 8192,
  });
  const input = result.toolUses.find((t) => t.name === "grade")?.input as
    | { score?: unknown; reason?: unknown; principles_broken?: unknown }
    | undefined;
  const score = typeof input?.score === "number" ? Math.round(input.score) : NaN;
  if (!(score >= 1 && score <= 5)) throw new Error("the judge returned no grade");
  return {
    score,
    reason: typeof input?.reason === "string" ? input.reason : "",
    principlesBroken: Array.isArray(input?.principles_broken) ? (input.principles_broken as string[]) : [],
  };
}

export async function judgeReplies(o: Observed, checks: CheckResult[], ctx: Ctx, runs = JUDGE_RUNS): Promise<ReplyVerdict[]> {
  const { template } = loadJudgePrompt();
  const verdicts: ReplyVerdict[] = [];
  for (const target of o.scenario.expect.replies) {
    const fields = judgeFields(o, target.turn, checks);
    const prompt = fillTemplate(template, fields);
    const grades: Grade[] = [];
    for (let i = 0; i < runs; i++) grades.push(await gradeOnce(prompt, ctx));
    verdicts.push({
      turn: target.turn,
      target: target.target,
      actual: fields.actual!,
      grades,
      pass: grades.filter((g) => g.score >= PASS_SCORE).length >= Math.min(PASS_RUNS, runs),
    });
  }
  return verdicts;
}
