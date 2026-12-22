// Live eval for the import plan step (opt-in, not in CI): profiles every
// fixture, asks Sonnet for a plan through the real buildImportPlan (verify and
// one repair round included) and scores it against expected.json.
//
//   IMPORT_EVAL_TENANT_ID=... IMPORT_EVAL_CONVERSATION_ID=... pnpm eval:import
//
// The two ids name a provider app-session conversation in the database the
// env points at; the Ctx comes from resolveAppSessionContext so every call is
// ledgered like a real run. Never point this at production.

import { config } from "dotenv";
config({ path: ".env.local" });

import { loadImportFixtures } from "@/__tests__/helpers/import-fixtures";
import { buildImportPlan } from "@/lib/import/build-plan";
import { profileFile, type FileProfile } from "@/lib/import/profile-workbook";
import { resolveAppSessionContext } from "@/lib/resolver";

import { passesBar, scorePlan, type PlanAnswerKey, type PlanScore } from "./score-plan";

async function main(): Promise<void> {
  const tenantId = process.env.IMPORT_EVAL_TENANT_ID;
  const conversationId = process.env.IMPORT_EVAL_CONVERSATION_ID;
  if (!tenantId || !conversationId) {
    console.error("Set IMPORT_EVAL_TENANT_ID and IMPORT_EVAL_CONVERSATION_ID (a provider app session in a dev database).");
    process.exit(2);
  }
  const ctx = await resolveAppSessionContext(tenantId, conversationId);
  if (!ctx) {
    console.error("That conversation is not a provider app session for that tenant.");
    process.exit(2);
  }

  const scores: PlanScore[] = [];
  let cost = 0;
  for (const fixture of loadImportFixtures()) {
    const key = fixture.expected.plan as PlanAnswerKey | undefined;
    if (!key) continue;
    const profiles: FileProfile[] = fixture.files.flatMap((f) => {
      const r = profileFile(f.bytes, f.name);
      return r.ok && r.route === "spreadsheet" ? [r.profile] : [];
    });
    const result = await buildImportPlan(ctx, profiles);
    cost += result.costMicros;
    if (!result.ok) {
      console.log(`${fixture.name}: FAILED (${result.error})`);
      continue;
    }
    const score = scorePlan(result.plan, key);
    scores.push(score);
    console.log(
      `${fixture.name}: columns ${score.columnsRight}/${score.columns}, entities ${score.entitiesRight}/${score.sheets}, joins ${score.joinsFound}/${score.joinsExpected}, repaired ${result.repaired}, flags ${result.flags.length}`,
    );
    for (const m of score.misses) console.log(`   miss ${m.sheet} "${m.column}": got ${m.got}, want ${m.want.join(" or ")}`);
    for (const w of score.wrongCritical) console.log(`   WRONG CRITICAL ${w.sheet} "${w.column}": got ${w.got}`);
  }
  const pass = passesBar(scores);
  console.log(`\nAI cost $${(cost / 1_000_000).toFixed(3)}. ${pass ? "PASS" : "FAIL"} (95% of columns right, zero wrong phone, money or date columns).`);
  process.exit(pass ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
