// Ask Sonnet for an import plan over every profiled sheet, verify it in code,
// give the model one repair round with the failures, then drop and flag
// whatever still fails. Runs inside the import run's Ctx so every call lands
// in UsageLedger.

import type Anthropic from "@anthropic-ai/sdk";

import { CLAUDE_SONNET, callClaude, computeCostMicros, type CallClaudeResult } from "@/lib/claude";
import { PLAN_SYSTEM, PLAN_TOOL_NAME, renderProfilesForPlan, renderRepairRequest } from "@/lib/import/plan-prompt";
import { ImportPlanSchema, type ImportPlan } from "@/lib/import/plan-schema";
import type { FileProfile } from "@/lib/import/profile-workbook";
import { dropFailing, verifyPlan, type PlanFlag, type PlanIssue } from "@/lib/import/verify-plan";
import { logger } from "@/lib/logger";
import type { Ctx } from "@/lib/resolver";

// About 5k output tokens for a typical account; between_tools thinking
// shares this budget.
const PLAN_MAX_TOKENS = 12_000;

export type BuildPlanResult =
  | {
      ok: true;
      plan: ImportPlan;
      flags: PlanFlag[];
      /** Issues the first plan had, before the repair round. */
      firstIssues: PlanIssue[];
      repaired: boolean;
      costMicros: number;
    }
  | { ok: false; error: string; costMicros: number };

const planTool = (): Anthropic.Tool => ({
  name: PLAN_TOOL_NAME,
  description: "Record the import plan: each sheet's entity and columns, and the joins between sheets.",
  input_schema: ImportPlanSchema.toJSONSchema() as Anthropic.Tool["input_schema"],
});

type Turn = { result: CallClaudeResult; plan: ImportPlan | null; parseError: string | null };

const readPlan = (result: CallClaudeResult): Pick<Turn, "plan" | "parseError"> => {
  const use = result.toolUses.find((t) => t.name === PLAN_TOOL_NAME);
  if (!use) return { plan: null, parseError: "No plan was recorded." };
  const parsed = ImportPlanSchema.safeParse(use.input);
  if (!parsed.success) {
    const first = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    return { plan: null, parseError: `The plan did not match the schema: ${first}` };
  }
  return { plan: parsed.data, parseError: null };
};

/** Build, verify and repair an import plan for one run's files. */
export async function buildImportPlan(ctx: Ctx, files: FileProfile[]): Promise<BuildPlanResult> {
  const tools = [planTool()];
  const messages: Anthropic.MessageParam[] = [
    { role: "user", content: `Profiles of every sheet the owner sent:\n\n${renderProfilesForPlan(files)}` },
  ];
  let costMicros = 0;

  const call = async (): Promise<Turn> => {
    const result = await callClaude({
      model: CLAUDE_SONNET,
      system: PLAN_SYSTEM,
      messages,
      tools,
      toolChoice: { type: "tool", name: PLAN_TOOL_NAME },
      ctx,
      purpose: "import_plan",
      maxTokens: PLAN_MAX_TOKENS,
    });
    costMicros += computeCostMicros(CLAUDE_SONNET, result.usage);
    return { result, ...readPlan(result) };
  };

  let first: Turn;
  try {
    first = await call();
  } catch (err) {
    logger.warn("import.plan.claude_failed", { tenantId: ctx.tenantId, err: String(err) });
    return { ok: false, error: "I couldn't read those files just now. Try again in a minute.", costMicros };
  }

  const firstIssues = first.plan ? verifyPlan(first.plan, files) : [];
  if (first.plan && firstIssues.length === 0) {
    return { ok: true, ...dropFailing(first.plan, []), firstIssues, repaired: false, costMicros };
  }

  // One repair round. Append-only: replay the reply exactly as returned
  // (thinking blocks included) and answer its tool call with the failures.
  const toolUseId = first.result.toolUses.find((t) => t.name === PLAN_TOOL_NAME)?.id;
  const feedback = first.plan ? renderRepairRequest(firstIssues) : `${first.parseError} Call ${PLAN_TOOL_NAME} with the whole plan.`;
  messages.push({ role: "assistant", content: first.result.rawAssistantContent as Anthropic.ContentBlockParam[] });
  messages.push({
    role: "user",
    content: toolUseId ? [{ type: "tool_result", tool_use_id: toolUseId, content: feedback, is_error: true }] : feedback,
  });

  let second: Turn | null = null;
  try {
    second = await call();
  } catch (err) {
    logger.warn("import.plan.repair_failed", { tenantId: ctx.tenantId, err: String(err) });
  }

  const finalPlan = second?.plan ?? first.plan;
  if (!finalPlan) {
    logger.warn("import.plan.invalid", { tenantId: ctx.tenantId, error: second?.parseError ?? first.parseError });
    return { ok: false, error: "I couldn't work out how those files fit together. Our team can take a look.", costMicros };
  }
  const remaining = verifyPlan(finalPlan, files);
  logger.info("import.plan.repaired", {
    tenantId: ctx.tenantId,
    firstIssues: firstIssues.length,
    remainingIssues: remaining.length,
  });
  return { ok: true, ...dropFailing(finalPlan, remaining), firstIssues, repaired: second?.plan != null, costMicros };
}
