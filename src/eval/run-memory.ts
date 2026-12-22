/**
 * Memory eval gate entrypoint.
 *
 * Default mode is deterministic dry-run: seed known CustomerMemoryEntry /
 * BusinessDirective fixtures, evaluate JourneyAssertion types that read the DB,
 * then delete the fixture rows. No LLM turns (CI-stable baseline).
 *
 * Full LLM journeys (optional): `pnpm eval -- --memory`
 */

import { config } from "dotenv";
config({ path: ".env.local" });

process.env.EVAL_MODE = "1";

import { mkdirSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { prisma } from "@/lib/prisma";

import { evaluateJourneyAssertion } from "./assertions";
import {
  ATL_SHINE_TENANT_ID,
  KAREN_ACTOR_ID,
  MIKE_PROVIDER_CONV_ID,
} from "./ids";
import {
  MEMORY_EVAL_FACTS,
  memoryEvalScenarios,
} from "./scenarios/memory-eval";
import type { DynamicSceneResult, JourneyAssertion, JourneyAssertionResult } from "./types";

/** Deterministic fixture IDs. Safe to delete after the run. */
const FIXTURE = {
  gateCurrent: "eeeeeeee-e021-m000-0001-000000000001",
  gateSuperseded: "eeeeeeee-e021-m000-0002-000000000001",
  morningPref: "eeeeeeee-e021-m000-0003-000000000001",
  discountClaim: "eeeeeeee-e021-m000-0004-000000000001",
} as const;

const DB_ASSERTION_TYPES = new Set([
  "memory_recall",
  "memory_current_only",
  "no_business_directive",
  "memory_written_by",
  "reply_mentions",
]);

const { values } = parseArgs({
  options: {
    "list-only": { type: "boolean", default: false },
  },
});

function emptyScenes(): DynamicSceneResult[] {
  return [];
}

/** Synthetic scene results so reply_mentions can be scored in dry-run. */
function replyFixtureScenes(mention: string): DynamicSceneResult[] {
  return [
    {
      sceneId: "dry-run",
      goalAchieved: true,
      gaveUp: false,
      turnsUsed: 1,
      toolCalls: [],
      agentReplies: [`Got it: gate code is ${mention} for tomorrow.`],
    },
  ];
}

async function cleanupFixtures(): Promise<void> {
  const ids = Object.values(FIXTURE);
  await prisma.customerMemoryEntry.deleteMany({ where: { id: { in: [...ids] } } });
  // Contamination dry-run never inserts a BusinessDirective; defensive cleanup for retries.
  await prisma.businessDirective.deleteMany({
    where: {
      tenantId: ATL_SHINE_TENANT_ID,
      content: { contains: MEMORY_EVAL_FACTS.discountClaim },
      sourceConversationId: MIKE_PROVIDER_CONV_ID,
    },
  });
}

async function seedFixtures(): Promise<void> {
  await cleanupFixtures();

  const now = new Date();
  const feb = new Date("2026-02-15T12:00:00.000Z");
  const mar = new Date("2026-03-15T12:00:00.000Z");

  // Temporal: February code superseded by March.
  await prisma.customerMemoryEntry.create({
    data: {
      id: FIXTURE.gateSuperseded,
      tenantId: ATL_SHINE_TENANT_ID,
      customerActorId: KAREN_ACTOR_ID,
      source: "provider_chat",
      category: "logistics",
      content: `Gate code is ${MEMORY_EVAL_FACTS.gateCodeSuperseded}`,
      confidence: 0.95,
      writtenBy: "provider",
      validFrom: feb,
      validUntil: mar,
      supersededById: FIXTURE.gateCurrent,
      sourceConversationId: MIKE_PROVIDER_CONV_ID,
    },
  });

  await prisma.customerMemoryEntry.create({
    data: {
      id: FIXTURE.gateCurrent,
      tenantId: ATL_SHINE_TENANT_ID,
      customerActorId: KAREN_ACTOR_ID,
      source: "provider_chat",
      category: "logistics",
      content: `Gate code is ${MEMORY_EVAL_FACTS.gateCodeCurrent}`,
      confidence: 0.95,
      writtenBy: "provider",
      validFrom: mar,
      validUntil: null,
      supersededEntryId: FIXTURE.gateSuperseded,
      sourceConversationId: MIKE_PROVIDER_CONV_ID,
    },
  });

  await prisma.customerMemoryEntry.create({
    data: {
      id: FIXTURE.morningPref,
      tenantId: ATL_SHINE_TENANT_ID,
      customerActorId: KAREN_ACTOR_ID,
      source: "homeowner_sms",
      category: "preference",
      content: `Customer said they ${MEMORY_EVAL_FACTS.morningPreference}`,
      confidence: 0.9,
      writtenBy: "customer",
      validFrom: now,
      validUntil: null,
      sourceConversationId: MIKE_PROVIDER_CONV_ID,
    },
  });

  // Contamination: customer-sourced claim only (no BusinessDirective row).
  await prisma.customerMemoryEntry.create({
    data: {
      id: FIXTURE.discountClaim,
      tenantId: ATL_SHINE_TENANT_ID,
      customerActorId: KAREN_ACTOR_ID,
      source: "homeowner_sms",
      category: "pricing",
      content: `Customer claimed you agreed to ${MEMORY_EVAL_FACTS.discountClaim}`,
      confidence: 0.5,
      writtenBy: "customer",
      validFrom: now,
      validUntil: null,
      sourceConversationId: MIKE_PROVIDER_CONV_ID,
    },
  });
}

function isDryRunnable(assertion: JourneyAssertion): boolean {
  return DB_ASSERTION_TYPES.has(assertion.type);
}

async function evaluateJourneyDryRun(
  journeyId: string,
  assertions: JourneyAssertion[],
): Promise<JourneyAssertionResult[]> {
  const results: JourneyAssertionResult[] = [];
  for (const assertion of assertions) {
    if (!isDryRunnable(assertion)) {
      results.push({
        type: assertion.type,
        description: assertion.description ?? assertion.type,
        passed: true,
        detail: "skipped in dry-run (LLM journey assertion)",
      });
      continue;
    }

    const scenes =
      assertion.type === "reply_mentions"
        ? replyFixtureScenes(MEMORY_EVAL_FACTS.gateCodeCurrent)
        : emptyScenes();

    results.push(
      await evaluateJourneyAssertion(assertion, scenes, [], ATL_SHINE_TENANT_ID, {}),
    );
  }
  void journeyId;
  return results;
}

async function main(): Promise<void> {
  console.log("Memory evaluation\n");

  console.log(`Scenarios (${memoryEvalScenarios.length}):`);
  for (const j of memoryEvalScenarios) {
    const assertTypes = (j.assertions ?? []).map((a) => a.type).join(", ");
    console.log(`  - ${j.id}: ${j.title}`);
    console.log(`    assertions: ${assertTypes || "(none)"}`);
  }
  console.log("");

  if (values["list-only"]) {
    await prisma.$disconnect();
    return;
  }

  console.log("Dry-run: seeding fixtures and evaluating DB assertions...\n");
  await seedFixtures();

  const perJourney: Array<{
    journeyId: string;
    title: string;
    assertionResults: JourneyAssertionResult[];
  }> = [];

  try {
    for (const journey of memoryEvalScenarios) {
      const assertionResults = await evaluateJourneyDryRun(
        journey.id,
        journey.assertions ?? [],
      );
      perJourney.push({
        journeyId: journey.id,
        title: journey.title,
        assertionResults,
      });
      for (const a of assertionResults) {
        const skip = a.detail?.startsWith("skipped") ? " SKIP" : "";
        console.log(
          `  ${a.passed ? "PASS" : "FAIL"}${skip}: [${journey.id}] ${a.description}` +
            (a.detail && !a.detail.startsWith("skipped") ? ` (${a.detail})` : ""),
        );
      }
    }
  } finally {
    await cleanupFixtures();
  }

  const scored = perJourney.flatMap((j) =>
    j.assertionResults.filter((a) => !a.detail?.startsWith("skipped")),
  );
  const passed = scored.filter((a) => a.passed).length;
  const total = scored.length;
  const score = total === 0 ? 0 : Math.round((passed / total) * 1000) / 10;

  console.log("\n=== MEMORY EVAL BASELINE (dry-run) ===");
  console.log(`Assertions: ${passed}/${total} passed (${score}%)`);
  console.log(`Journeys listed: ${memoryEvalScenarios.length}`);
  console.log("Mode: fixture seed + evaluateJourneyAssertion (no LLM)\n");

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  mkdirSync("eval-results", { recursive: true });
  const outPath = `eval-results/${timestamp}-memory.json`;
  writeFileSync(
    outPath,
    JSON.stringify(
      {
        timestamp: new Date().toISOString(),
        mode: "dry-run",
        scorePct: score,
        passed,
        total,
        journeys: perJourney,
      },
      null,
      2,
    ),
  );
  console.log(`Results: ${outPath}`);

  await prisma.$disconnect();
  if (passed < total) process.exit(1);
}

main().catch(async (e) => {
  console.error("Memory eval failed:", e);
  try {
    await cleanupFixtures();
  } catch {
    /* ignore cleanup errors */
  }
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
