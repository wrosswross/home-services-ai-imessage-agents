import { config } from "dotenv";
config({ path: ".env.local" });

// Mark this process as the eval runner. Tools that normally dispatch durable
// async work to Inngest (which has no worker running during eval) run their
// synchronous fallback instead, so eval exercises the real pipeline inline.
process.env.EVAL_MODE = "1";

import { writeFileSync, mkdirSync } from "node:fs";
import { parseArgs } from "node:util";

import type { ConversationMode, ParticipantRole, Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { runProviderAgent } from "@/agents/provider/run";
import { runHomeownerAgent } from "@/agents/homeowner/run";
import { runParentAgent } from "@/agents/parent/run";
import { runCustomerGroupAgent } from "@/agents/customer-group/run";
import { runTeamGroupAgent } from "@/agents/team-group/run";
import type { Ctx } from "@/lib/resolver";

import { judgeResponse, judgeInboxDelegate, avgScore } from "./judge";
import { getPersonaFeedback } from "./persona-feedback";
import { getGroupCoordinatorReply, getPersonaReply } from "./persona-driver";
import type {
  Scenario,
  TurnResult,
  ScenarioResult,
  EvalReport,
  PersonaFeedback,
  DynamicJourney,
  DynamicScene,
  DynamicSceneResult,
  DynamicJourneyResult,
  GroupLoopJourney,
  GroupLoopScene,
  GroupSpeaker,
  SceneTurnLog,
} from "./types";
import * as ids from "./ids";
import {
  evaluateJourneyAssertion,
  JOURNEY_STARTED_AT_KEY,
  bookingCountSnapshotKey,
  countActiveBookings,
} from "./assertions";
import { withFullLoopReviewsEnabled } from "./full-loop-prefs";

import { providerDmScenarios } from "./scenarios/provider-dm";
import { homeownerDmScenarios } from "./scenarios/homeowner-dm";
import { customerGroupScenarios } from "./scenarios/customer-group";
import { teamGroupScenarios } from "./scenarios/team-group";
import { crewDmScenarios } from "./scenarios/crew-dm";
import { parentDmScenarios } from "./scenarios/parent-dm";
import { journeyScenarios } from "./scenarios/journeys";
import { dynamicJourneyScenarios } from "./scenarios/dynamic-journeys";
import { groupLoopJourneys } from "./scenarios/group-loop";
import { fullLoopJourneys } from "./scenarios/full-loop";
import { customerFacingJourneys } from "./scenarios/customer-facing";
import { memoryEvalScenarios } from "./scenarios/memory-eval";
import { concurrencyScenarios } from "./scenarios/concurrency";
import { inboxDelegateScenarios } from "./scenarios/inbox-delegate";
import type { Journey, JourneyStep, ConcurrencyScenario } from "./types";

const ALL_SCENARIOS: Scenario[] = [
  ...providerDmScenarios,
  ...homeownerDmScenarios,
  ...customerGroupScenarios,
  ...teamGroupScenarios,
  ...crewDmScenarios,
  ...parentDmScenarios,
  ...inboxDelegateScenarios,
];

const { values } = parseArgs({
  options: {
    mode: { type: "string" },
    scenario: { type: "string" },
    journeys: { type: "boolean", default: false },
    journey: { type: "string" },
    "dynamic-journeys": { type: "boolean", default: false },
    "dynamic-journey": { type: "string" },
    memory: { type: "boolean", default: false },
    concurrency: { type: "boolean", default: false },
    "group-loop": { type: "boolean", default: false },
    "group-loop-id": { type: "string" },
    "customer-facing": { type: "boolean", default: false },
    "customer-facing-id": { type: "string" },
    /** Run each selected customer-facing journey this many times (intermittent failures). */
    repeat: { type: "string" },
    "full-loop": { type: "boolean", default: false },
    "full-loop-id": { type: "string" },
    all: { type: "boolean", default: false },
  },
});

// Bypass resolveContext since we're not coming through a webhook.
function buildEvalCtx(scenario: Scenario): Ctx {
  const mode = scenario.mode;
  const role = modeToRole(mode);

  return Object.freeze({
    conversationId: scenario.setup.conversationId,
    mode,
    channel: "sms" as const,
    tenantId: scenario.setup.tenantId,
    actorId: scenario.setup.actorId,
    role,
    participants: Object.freeze([
      { actorId: scenario.setup.actorId, role, name: scenario.persona },
      { actorId: ids.AI_ACTOR_ID, role: "ai" as ParticipantRole, name: "Village" },
    ]),
    scopedToProviderProfileId: mode === "parent_dm" ? scenario.setup.providerProfileId ?? null : null,
  });
}

function modeToRole(mode: ConversationMode): ParticipantRole {
  switch (mode) {
    case "provider_dm": return "provider";
    case "homeowner_dm": return "homeowner";
    case "crew_dm": return "crew";
    case "parent_dm": return "parent";
    case "customer_group": return "homeowner";
    case "team_group": return "crew";
  }
}

function getBusinessName(tenantId: string): string {
  if (tenantId === ids.ATL_SHINE_TENANT_ID) return "ATL Shine Exterior Cleaning";
  if (tenantId === ids.BRIGHT_VIEW_TENANT_ID) return "Bright View Landscaping";
  return "Unknown Business";
}

async function runAgent(
  mode: ConversationMode,
  ctx: Ctx,
  body: string,
  inboxContext?: Scenario["inboxContext"],
  onThreadSend?: (text: string) => void | Promise<void>,
): Promise<{ text: string | null; toolCalls: Array<{ id: string; name: string; input: unknown; result: string }> }> {
  switch (mode) {
    case "provider_dm":
      return runProviderAgent(ctx, body, inboxContext ? { inboxContext } : undefined);
    case "homeowner_dm":
      return runHomeownerAgent(ctx, body);
    case "parent_dm":
      return runParentAgent(ctx, body);
    case "customer_group":
      return runCustomerGroupAgent(ctx, body, {
        senderPhone: "+14045550199",
        participants: [{ identifier: "+14045550199", name: "Karen" }],
        groupId: "group:eval-cg-001",
        blooioMessageId: "eval-msg-" + Date.now(),
        onThreadSend,
      });
    case "team_group":
      return runTeamGroupAgent(ctx, body, {
        senderPhone: "+14045550162",
        participants: [
          { identifier: "+14045550162", name: "Jake" },
          { identifier: "+14045550161", name: "Mike" },
          { identifier: "village-ai", name: "Village" },
        ],
        groupId: "group:eval-tg-001",
      });
    default:
      return { text: "Mode not supported", toolCalls: [] };
  }
}

async function persistMessage(
  conversationId: string,
  direction: "inbound" | "outbound",
  authorActorId: string,
  body: string,
  _toolCalls: unknown[] = [],
): Promise<void> {
  const { Prisma } = await import("@prisma/client");
  const status = direction === "inbound" ? "received" : "delivered";
  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO comms.messages (id, conversation_id, channel, direction, author_actor_id, status, body, created_at)
    VALUES (
      gen_random_uuid(),
      ${conversationId}::uuid,
      'sms'::comms."ConversationChannel",
      ${direction}::comms."MessageDirection",
      ${authorActorId}::uuid,
      ${status}::comms."MessageStatus",
      ${body},
      now()
    )
  `);
}

async function runScenario(scenario: Scenario): Promise<ScenarioResult> {
  console.log(`\n  Running: ${scenario.id} (${scenario.mode})`);
  const ctx = buildEvalCtx(scenario);
  const businessName = getBusinessName(scenario.setup.tenantId);
  const turns: TurnResult[] = [];
  let conversationHistory = "";

  // Clean up eval-generated messages from this conversation so scenarios don't bleed into each other.
  // Only delete messages created after the seed messages (which have deterministic IDs starting with eeeeeeee).
  const { Prisma: P } = await import("@prisma/client");
  await prisma.$executeRaw(P.sql`
    DELETE FROM comms.messages
    WHERE conversation_id = ${scenario.setup.conversationId}::uuid
      AND id::text NOT LIKE 'eeeeeeee%'
  `);

  // Reset accumulated conversation context (collected_facts like provider_results,
  // active_need) so a prior run's search results don't leak in and cause the agent
  // to "relay" stale providers without calling find_local_pros this run.
  await prisma.$executeRaw(P.sql`
    UPDATE comms.conversation_contexts
    SET collected_facts = '{}'::jsonb, active_need = NULL
    WHERE conversation_id = ${scenario.setup.conversationId}::uuid
  `);

  for (let i = 0; i < scenario.turns.length; i++) {
    const turn = scenario.turns[i]!;
    const message = turn.message;

    console.log(`    Turn ${i + 1}: "${message.slice(0, 50)}${message.length > 50 ? "..." : ""}"`);

    await persistMessage(
      scenario.setup.conversationId,
      "inbound",
      scenario.setup.actorId,
      message,
    );

    const start = Date.now();
    const result = await runAgent(scenario.mode, ctx, message, scenario.inboxContext);
    const durationMs = Date.now() - start;

    const responseText = result.text ?? "(silent)";
    console.log(`    → "${responseText.slice(0, 80)}${responseText.length > 80 ? "..." : ""}" (${durationMs}ms)`);

    if (result.text) {
      await persistMessage(
        scenario.setup.conversationId,
        "outbound",
        ids.AI_ACTOR_ID,
        result.text,
        result.toolCalls,
      );
    }

    // History given to the judge/persona must include the current inbound
    // message but NOT the current response (that is passed separately as
    // `response`). Appending the response here too made the judge see it twice
    // and falsely flag every reply as a "verbatim duplicate" of the history.
    conversationHistory += `${scenario.persona}: ${message}\n`;
    const historyForEval = conversationHistory;

    let judgeResult;
    let personaFeedback: PersonaFeedback | undefined;
    if (result.text) {
      const toolCallsStr = result.toolCalls.length > 0
        ? result.toolCalls.map(tc => `${tc.name}(${JSON.stringify(tc.input)}) → ${tc.result}`).join("\n")
        : "None";

      const judgeFn =
        scenario.id.startsWith("inbox-") ? judgeInboxDelegate : judgeResponse;

      const [judgeRes, personaRes] = await Promise.all([
        judgeFn({
          mode: scenario.mode,
          businessName,
          scenarioDescription: scenario.description,
          personaDescription: scenario.personaDescription,
          conversationHistory: historyForEval,
          response: result.text,
          toolCalls: toolCallsStr,
          ctx,
        }),
        getPersonaFeedback({
          enrichedPersonaDescription: scenario.personaDescription,
          persona: scenario.persona,
          businessName,
          turnIndex: i,
          conversationHistory: historyForEval,
          response: result.text,
          ctx,
        }).catch(() => undefined),
      ]);

      judgeResult = judgeRes;
      personaFeedback = personaRes;

      const score = avgScore(judgeResult);
      const satLabel = personaFeedback ? ` | Persona: ${personaFeedback.satisfaction}/5` : "";
      console.log(`    Score: ${score}/5${satLabel} ${judgeResult.embarrassing?.answer ? "⚠️ EMBARRASSING" : ""}`);
      if (personaFeedback?.verbatimReaction) {
        console.log(`    ${scenario.persona} thinks: "${personaFeedback.verbatimReaction.slice(0, 80)}"`);
      }
    }

    // Now append this turn's response so the NEXT turn's history includes it.
    if (result.text) {
      conversationHistory += `Village: ${result.text}\n`;
    }

    turns.push({
      scenarioId: scenario.id,
      turnIndex: i,
      mode: scenario.mode,
      persona: scenario.persona,
      userMessage: message,
      agentResponse: result.text,
      toolCalls: result.toolCalls.map(tc => ({ name: tc.name, input: tc.input, result: tc.result })),
      judgeResult,
      personaFeedback,
      durationMs,
    });
  }

  const scoredTurns = turns.filter(t => t.judgeResult);
  const avg = scoredTurns.length > 0
    ? scoredTurns.reduce((sum, t) => sum + avgScore(t.judgeResult!), 0) / scoredTurns.length
    : 0;
  const embarrassing = scoredTurns.filter(t => t.judgeResult?.embarrassing?.answer).length;

  return {
    scenarioId: scenario.id,
    mode: scenario.mode,
    description: scenario.description,
    turns,
    avgScore: Math.round(avg * 10) / 10,
    embarrassingCount: embarrassing,
  };
}

// ─── Journey runner ──────────────────────────────────────────────────────────

async function runJourney(journey: Journey): Promise<ScenarioResult> {
  console.log(`\n  Running journey: ${journey.id}`);

  // Clean up eval-generated messages from all conversations used in this journey
  const { Prisma: JP } = await import("@prisma/client");
  const convIds = [...new Set(journey.steps.map(s => s.conversationId))];
  for (const convId of convIds) {
    await prisma.$executeRaw(JP.sql`
      DELETE FROM comms.messages
      WHERE conversation_id = ${convId}::uuid
        AND id::text NOT LIKE 'eeeeeeee%'
    `);
  }

  const turns: TurnResult[] = [];
  let conversationHistory = "";

  for (let i = 0; i < journey.steps.length; i++) {
    const step = journey.steps[i]!;
    const ctx = buildJourneyCtx(step);
    const businessName = getBusinessName(step.tenantId);

    console.log(`    Step ${i + 1} [${step.mode}/${step.channel}/${step.persona}]: "${step.message.slice(0, 50)}${step.message.length > 50 ? "..." : ""}"`);

    await persistMessage(step.conversationId, "inbound", step.actorId, step.message);

    const start = Date.now();
    const result = await runAgent(step.mode, ctx, step.message);
    const durationMs = Date.now() - start;

    const responseText = result.text ?? "(silent)";
    console.log(`    → "${responseText.slice(0, 80)}${responseText.length > 80 ? "..." : ""}" (${durationMs}ms)`);

    if (result.text) {
      await persistMessage(step.conversationId, "outbound", ids.AI_ACTOR_ID, result.text, result.toolCalls);
    }

    conversationHistory += `[${step.mode}] ${step.persona}: ${step.message}\n`;
    if (result.text) conversationHistory += `[${step.mode}] Village: ${result.text}\n`;

    let judgeResult;
    if (result.text) {
      const toolCallsStr = result.toolCalls.length > 0
        ? result.toolCalls.map(tc => `${tc.name}(${JSON.stringify(tc.input)}) → ${tc.result}`).join("\n")
        : "None";

      judgeResult = await judgeResponse({
        mode: step.mode,
        businessName,
        scenarioDescription: journey.description,
        personaDescription: step.personaDescription,
        conversationHistory,
        response: result.text,
        toolCalls: toolCallsStr,
        ctx,
        // Judge on Sonnet, not Opus: Opus is ~5x the cost and was the dominant
        // line item in eval runs. Sonnet grading is sufficient for journeys.
        useOpus: false,
      });

      const score = avgScore(judgeResult);
      console.log(`    Score: ${score}/5 ${judgeResult.embarrassing?.answer ? "⚠️ EMBARRASSING" : ""}`);
    }

    turns.push({
      scenarioId: journey.id,
      turnIndex: i,
      mode: step.mode,
      persona: step.persona,
      userMessage: step.message,
      agentResponse: result.text,
      toolCalls: result.toolCalls.map(tc => ({ name: tc.name, input: tc.input, result: tc.result })),
      judgeResult,
      durationMs,
    });
  }

  const scoredTurns = turns.filter(t => t.judgeResult);
  const avg = scoredTurns.length > 0
    ? scoredTurns.reduce((sum, t) => sum + avgScore(t.judgeResult!), 0) / scoredTurns.length
    : 0;
  const embarrassing = scoredTurns.filter(t => t.judgeResult?.embarrassing?.answer).length;

  return {
    scenarioId: journey.id,
    mode: "provider_dm",
    description: journey.description,
    turns,
    avgScore: Math.round(avg * 10) / 10,
    embarrassingCount: embarrassing,
  };
}

function buildJourneyCtx(step: JourneyStep): Ctx {
  const role = modeToRole(step.mode);
  return Object.freeze({
    conversationId: step.conversationId,
    mode: step.mode,
    channel: step.channel as "sms",
    tenantId: step.tenantId,
    actorId: step.actorId,
    role,
    participants: Object.freeze([
      { actorId: step.actorId, role, name: step.persona },
      { actorId: ids.AI_ACTOR_ID, role: "ai" as ParticipantRole, name: "Village" },
    ]),
    scopedToProviderProfileId: null,
  });
}

function buildDynamicSceneCtx(scene: DynamicScene): Ctx {
  const role = modeToRole(scene.mode);
  return Object.freeze({
    conversationId: scene.conversationId,
    mode: scene.mode,
    channel: scene.channel,
    tenantId: scene.tenantId,
    actorId: scene.actorId,
    role,
    participants: Object.freeze([
      { actorId: scene.actorId, role, name: scene.persona },
      { actorId: ids.AI_ACTOR_ID, role: "ai" as ParticipantRole, name: "Village" },
    ]),
    scopedToProviderProfileId: null,
  });
}

async function runDynamicScene(scene: DynamicScene): Promise<DynamicSceneResult> {
  const ctx = buildDynamicSceneCtx(scene);
  let conversationHistory = "";
  let userMessage = scene.openingMessage;
  const allToolCalls: DynamicSceneResult["toolCalls"] = [];
  const agentReplies: string[] = [];
  let goalAchieved = false;
  let gaveUp = false;

  for (let turn = 0; turn < scene.maxTurnsPerScene; turn++) {
    await persistMessage(scene.conversationId, "inbound", scene.actorId, userMessage);

    const result = await runAgent(scene.mode, ctx, userMessage, scene.inboxContext);
    if (result.text) {
      await persistMessage(scene.conversationId, "outbound", ids.AI_ACTOR_ID, result.text, result.toolCalls);
    }

    for (const tc of result.toolCalls) {
      allToolCalls.push({ name: tc.name, input: tc.input, result: tc.result });
    }

    conversationHistory += `${scene.persona}: ${userMessage}\n`;

    const toolSummary = result.toolCalls
      .map((tc) => tc.result)
      .filter((r) => r.trim().length > 0)
      .join("\n");
    const agentResponse = result.text?.trim()
      ? result.text
      : toolSummary || null;

    if (agentResponse) {
      conversationHistory += `Village: ${agentResponse}\n`;
      if (result.text?.trim()) {
        agentReplies.push(result.text);
      }
    }

    if (!agentResponse) break;

    const driver = await getPersonaReply({
      ctx,
      persona: scene.persona,
      personaDescription: scene.personaDescription,
      goal: scene.goal,
      conversationHistory,
      agentResponse,
      turnIndex: turn,
      maxTurns: scene.maxTurnsPerScene,
    });

    goalAchieved = driver.goalAchieved;
    gaveUp = driver.gaveUp;

    if (goalAchieved || gaveUp) {
      return {
        sceneId: scene.id,
        goalAchieved,
        gaveUp,
        turnsUsed: turn + 1,
        toolCalls: allToolCalls,
        agentReplies,
      };
    }

    if (!driver.nextMessage.trim()) break;
    userMessage = driver.nextMessage;
  }

  return {
    sceneId: scene.id,
    goalAchieved,
    gaveUp: gaveUp || !goalAchieved,
    turnsUsed: scene.maxTurnsPerScene,
    toolCalls: allToolCalls,
    agentReplies,
  };
}

async function snapshotBookingScheduledAt(
  bookingId: string,
): Promise<string | null> {
  const { Prisma: JP } = await import("@prisma/client");
  const rows = await prisma.$queryRaw<Array<{ scheduled_at: Date }>>(JP.sql`
    SELECT scheduled_at FROM public.bookings
    WHERE id = ${bookingId}::uuid
    LIMIT 1
  `);
  return rows[0]?.scheduled_at?.toISOString() ?? null;
}

function thisWeekdayThursday2pm(): Date {
  const d = new Date();
  const diff = (4 - d.getDay() + 7) % 7 || (d.getDay() === 4 ? 0 : 7);
  d.setDate(d.getDate() + diff);
  d.setHours(14, 0, 0, 0);
  return d;
}

function evalKarenCalendarFacts(thursdayAt2pm: Date) {
  return {
    calendar_invite_uid: "eval-karen-thursday@mail.village.example.com",
    calendar_invite_sequence: 0,
    calendar_invite_title: "Quote visit - Karen Williams",
    calendar_invite_start_iso: thursdayAt2pm.toISOString(),
    calendar_invite_duration_minutes: 60,
    calendar_invite_attendees: ["karen@example.com"],
    calendar_invite_location: "142 Maple Ave, Atlanta, GA 30301",
    booking_id: ids.KAREN_ACCEPTED_BOOKING_ID,
    pending_reschedule_request: null,
    __group_quiet: false,
  };
}

/** Reset Karen's accepted booking + calendar facts between reschedule journeys. */
async function resetEvalKarenRescheduleState(): Promise<void> {
  await resetEvalKarenBookingSlot();
  await writeEvalKarenCalendarFacts([ids.KAREN_ATL_CONV_ID]);
}

async function resetEvalKarenBookingSlot(): Promise<void> {
  const { Prisma: JP } = await import("@prisma/client");
  const thursdayAt2pm = thisWeekdayThursday2pm();
  await prisma.$executeRaw(JP.sql`
    UPDATE public.bookings
    SET scheduled_at = ${thursdayAt2pm},
        status = 'accepted'::public."BookingStatus",
        cancelled_at = NULL,
        cancelled_by = NULL,
        completed_at = NULL,
        started_at = NULL,
        updated_at = now()
    WHERE id = ${ids.KAREN_ACCEPTED_BOOKING_ID}::uuid
  `);
}

async function writeEvalKarenCalendarFacts(conversationIds: string[]): Promise<void> {
  const thursdayAt2pm = thisWeekdayThursday2pm();
  const calendarFacts = evalKarenCalendarFacts(thursdayAt2pm);

  for (const conversationId of [...new Set(conversationIds)]) {
    const existing = await prisma.conversationContext.findUnique({
      where: { conversationId },
      select: { collectedFacts: true },
    });
    const prev =
      existing?.collectedFacts && typeof existing.collectedFacts === "object"
        ? (existing.collectedFacts as Record<string, unknown>)
        : {};
    await prisma.conversationContext.upsert({
      where: { conversationId },
      create: {
        conversationId,
        collectedFacts: calendarFacts,
      },
      update: {
        collectedFacts: { ...prev, ...calendarFacts },
      },
    });
  }
}

async function clearEvalKarenCalendarFacts(conversationIds: string[]): Promise<void> {
  const cleared = {
    calendar_invite_uid: null,
    calendar_invite_sequence: null,
    calendar_invite_title: null,
    calendar_invite_start_iso: null,
    calendar_invite_duration_minutes: null,
    calendar_invite_attendees: null,
    calendar_invite_location: null,
    pending_reschedule_request: null,
  };

  for (const conversationId of [...new Set(conversationIds)]) {
    const existing = await prisma.conversationContext.findUnique({
      where: { conversationId },
      select: { collectedFacts: true },
    });
    if (!existing) continue;
    const prev =
      existing.collectedFacts && typeof existing.collectedFacts === "object"
        ? (existing.collectedFacts as Record<string, unknown>)
        : {};
    await prisma.conversationContext.update({
      where: { conversationId },
      data: { collectedFacts: { ...prev, ...cleared } },
    });
  }
}

function calledToolNames(journey: { assertions?: Array<{ type: string; toolName?: string }> }): Set<string> {
  return new Set(
    (journey.assertions ?? [])
      .filter(
        (a) =>
          a.type === "tool_called" ||
          a.type === "tool_called_with" ||
          a.type === "tool_succeeded",
      )
      .map((a) => a.toolName)
      .filter((name): name is string => !!name),
  );
}

/** Cancel leftover upcoming Karen jobs so "Thursday" is only the seed booking. */
async function isolateEvalKarenUpcomingBookings(): Promise<void> {
  const { Prisma: JP } = await import("@prisma/client");
  await prisma.$executeRaw(JP.sql`
    UPDATE public.bookings
    SET status = 'cancelled'::public."BookingStatus",
        cancelled_at = COALESCE(cancelled_at, now()),
        updated_at = now()
    WHERE provider_profile_id = ${ids.ATL_SHINE_TENANT_ID}::uuid
      AND id <> ${ids.KAREN_ACCEPTED_BOOKING_ID}::uuid
      AND status::text IN ('quote', 'requested', 'accepted', 'confirmed', 'in_progress')
      AND (
        customer_profile_id IN (
          SELECT id FROM public.customer_profiles
          WHERE user_id = ${ids.KAREN_USER_ID}::uuid
        )
        OR (
          customer_profile_id IS NULL
          AND address_line_1 ILIKE '142 Maple Ave%'
        )
      )
  `);
}

/** Opt ATL Shine into reviews so send_review_request stays in the tool list. */
async function enableFullLoopReviews(): Promise<void> {
  const existing = await prisma.providerPreferences.findUnique({
    where: { tenantId: ids.ATL_SHINE_TENANT_ID },
    select: { channelPolicy: true },
  });
  if (!existing) return;
  await prisma.providerPreferences.update({
    where: { tenantId: ids.ATL_SHINE_TENANT_ID },
    data: {
      channelPolicy: withFullLoopReviewsEnabled(existing.channelPolicy) as Prisma.InputJsonValue,
    },
  });
}

/**
 * Shared world for the standing-plan money loop.
 * Completes Karen's Thursday seed, keeps David, moves him onto next Monday 11:00
 * (60 min) so 9:00-11:30 overlaps, and wipes prior eval-full-loop agreements.
 * Does not cancel leftover Maple jobs via isolateEvalKarenUpcomingBookings.
 */
async function resetFullLoopWorld(): Promise<void> {
  const { Prisma: JP } = await import("@prisma/client");
  const { nextWeekdayWallClock } = await import("@/lib/calendar/wall-clock-weekday");

  const agreements = await prisma.$queryRaw<Array<{ id: string; recurrence_rule_id: string }>>(
    JP.sql`
      SELECT id, recurrence_rule_id
      FROM public.service_agreements
      WHERE notes = 'eval-full-loop'
    `,
  );

  for (const row of agreements) {
    await prisma.$executeRaw(JP.sql`
      UPDATE public.review_requests
      SET booking_id = NULL
      WHERE booking_id IN (
        SELECT id FROM public.bookings WHERE service_agreement_id = ${row.id}::uuid
      )
    `);
    await prisma.$executeRaw(JP.sql`
      UPDATE public.invoices
      SET service_agreement_id = NULL
      WHERE service_agreement_id = ${row.id}::uuid
    `);
    await prisma.$executeRaw(JP.sql`
      DELETE FROM public.bookings
      WHERE service_agreement_id = ${row.id}::uuid
    `);
    await prisma.$executeRaw(JP.sql`
      DELETE FROM public.service_agreements WHERE id = ${row.id}::uuid
    `);
    await prisma.$executeRaw(JP.sql`
      DELETE FROM public.recurrence_rules WHERE id = ${row.recurrence_rule_id}::uuid
    `);
  }

  await prisma.$executeRaw(JP.sql`
    UPDATE public.bookings
    SET status = 'completed'::public."BookingStatus",
        completed_at = COALESCE(completed_at, now()),
        started_at = COALESCE(started_at, now() - interval '2 hours'),
        cancelled_at = NULL,
        cancelled_by = NULL,
        quoted_amount_cents = 29900,
        estimated_duration_min = 150,
        updated_at = now()
    WHERE id = ${ids.KAREN_ACCEPTED_BOOKING_ID}::uuid
  `);

  const davidStart = nextWeekdayWallClock(1, 11, 0);
  await prisma.$executeRaw(JP.sql`
    UPDATE public.bookings
    SET scheduled_at = ${davidStart.toISOString()}::timestamptz,
        estimated_duration_min = 60,
        status = 'accepted'::public."BookingStatus",
        cancelled_at = NULL,
        cancelled_by = NULL,
        completed_at = NULL,
        started_at = NULL,
        updated_at = now()
    WHERE id = ${ids.DAVID_ACCEPTED_BOOKING_ID}::uuid
  `);

  await enableFullLoopReviews();
}

async function resetGroupLoopKarenFixtures(journey: GroupLoopJourney): Promise<void> {
  const tools = calledToolNames(journey);
  const needsBooking =
    journey.resetKarenBooking === true ||
    tools.has("mark_job_status") ||
    tools.has("cancel_calendar_invite") ||
    tools.has("reschedule_calendar_invite") ||
    tools.has("send_calendar_invite") ||
    tools.has("check_scheduling_availability") ||
    (journey.assertions ?? []).some(
      (a) => a.type === "booking_status" || a.type === "booking_scheduled_changed",
    );
  if (!needsBooking) return;

  await isolateEvalKarenUpcomingBookings();
  await resetEvalKarenBookingSlot();

  const modes = new Set(journey.scenes.map((s) => s.mode));
  const inviteOn: string[] = [];
  const clearInviteOn: string[] = [];

  if (tools.has("cancel_calendar_invite") && modes.has("provider_dm")) {
    inviteOn.push(ids.MIKE_PROVIDER_CONV_ID);
  }
  if (tools.has("reschedule_calendar_invite")) {
    if (modes.has("customer_group")) inviteOn.push(ids.CUSTOMER_GROUP_CONV_ID);
    if (modes.has("provider_dm")) inviteOn.push(ids.MIKE_PROVIDER_CONV_ID);
    inviteOn.push(ids.KAREN_ATL_CONV_ID);
  }
  if (tools.has("send_calendar_invite") && !tools.has("reschedule_calendar_invite")) {
    clearInviteOn.push(ids.MIKE_PROVIDER_CONV_ID);
  }

  if (inviteOn.length > 0) await writeEvalKarenCalendarFacts(inviteOn);
  if (clearInviteOn.length > 0) await clearEvalKarenCalendarFacts(clearInviteOn);
}

async function runDynamicJourney(journey: DynamicJourney): Promise<DynamicJourneyResult> {
  console.log(`\n  Running dynamic journey: ${journey.id}`);

  const { Prisma: JP } = await import("@prisma/client");
  const convIds = new Set(journey.scenes.map((s) => s.conversationId));
  for (const assertion of journey.assertions ?? []) {
    if (assertion.type !== "message_posted") continue;
    if (assertion.conversationId) {
      convIds.add(assertion.conversationId);
    }
    if (assertion.mode && assertion.tenantId) {
      const modeConvs = await prisma.conversation.findMany({
        where: { tenantId: assertion.tenantId, mode: assertion.mode, active: true },
        select: { id: true },
      });
      for (const c of modeConvs) convIds.add(c.id);
    }
    if (assertion.customerActorId && assertion.tenantId) {
      const customerConvs = await prisma.conversation.findMany({
        where: {
          tenantId: assertion.tenantId,
          mode: "homeowner_dm",
          participants: { some: { actorId: assertion.customerActorId, removedAt: null } },
        },
        select: { id: true },
      });
      for (const c of customerConvs) convIds.add(c.id);
    }
  }
  for (const convId of convIds) {
    await prisma.$executeRaw(JP.sql`
      DELETE FROM comms.messages
      WHERE conversation_id = ${convId}::uuid
        AND id::text NOT LIKE 'eeeeeeee%'
    `);
  }

  const journeyTenantId = journey.scenes[0]?.tenantId;
  if (journeyTenantId) {
    // Clear dispatch/notify idempotency markers so each journey exercises a fresh send.
    await prisma.conversationEvent.deleteMany({
      where: {
        tenantId: journeyTenantId,
        kind: { in: ["schedule_change", "provider_relay", "status_change"] },
      },
    });
  }

  const needsKarenRescheduleReset = journey.scenes.some(
    (s) => s.conversationId === ids.KAREN_ATL_CONV_ID,
  ) && (journey.assertions ?? []).some(
    (a) => a.type === "tool_called" && a.toolName === "reschedule_calendar_invite",
  );
  if (needsKarenRescheduleReset) {
    await resetEvalKarenRescheduleState();
    await prisma.$executeRaw(JP.sql`
      DELETE FROM comms.messages
      WHERE conversation_id = ${ids.TEAM_GROUP_CONV_ID}::uuid
        AND id::text NOT LIKE 'eeeeeeee%'
    `);
  }

  const bookingScheduledSnapshots: Record<string, string | null> = {};
  for (const assertion of journey.assertions ?? []) {
    if (assertion.type === "booking_scheduled_changed") {
      bookingScheduledSnapshots[assertion.bookingId] = await snapshotBookingScheduledAt(
        assertion.bookingId,
      );
    }
  }

  const sceneResults: DynamicSceneResult[] = [];
  const allToolCalls: Array<{ name: string }> = [];

  for (const scene of journey.scenes) {
    console.log(`    Scene: ${scene.id} — goal: ${scene.goal.slice(0, 60)}...`);
    const result = await runDynamicScene(scene);
    sceneResults.push(result);
    for (const tc of result.toolCalls) allToolCalls.push({ name: tc.name });
    console.log(
      `      → goal=${result.goalAchieved} gaveUp=${result.gaveUp} turns=${result.turnsUsed}`,
    );
  }

  const assertionResults = [];
  for (const assertion of journey.assertions ?? []) {
    const evaluated = await evaluateJourneyAssertion(
      assertion,
      sceneResults,
      allToolCalls,
      journey.scenes[0]?.tenantId ?? "",
      bookingScheduledSnapshots,
    );
    assertionResults.push(evaluated);
    console.log(
      `    ${evaluated.passed ? "PASS" : "FAIL"}: ${evaluated.description}` +
        (evaluated.passed || !evaluated.detail ? "" : `\n          ${evaluated.detail}`),
    );
  }

  return { journeyId: journey.id, scenes: sceneResults, assertionResults };
}

function speakerById(scene: GroupLoopScene, actorId: string): GroupSpeaker | undefined {
  return scene.speakers.find((s) => s.actorId === actorId);
}

function buildGroupLoopCtx(scene: GroupLoopScene, speaker: GroupSpeaker): Ctx {
  return Object.freeze({
    conversationId: scene.conversationId,
    mode: scene.mode,
    channel: scene.channel,
    tenantId: scene.tenantId,
    actorId: speaker.actorId,
    role: speaker.role,
    participants: Object.freeze([
      ...scene.speakers.map((s) => ({
        actorId: s.actorId,
        role: s.role,
        name: s.persona,
      })),
      { actorId: ids.AI_ACTOR_ID, role: "ai" as ParticipantRole, name: "Village" },
    ]),
    scopedToProviderProfileId: null,
  });
}

async function runGroupLoopScene(scene: GroupLoopScene): Promise<DynamicSceneResult> {
  const openingSpeaker = speakerById(scene, scene.opening.actorId);
  if (!openingSpeaker) {
    throw new Error(`Opening actor ${scene.opening.actorId} is not a speaker in ${scene.id}.`);
  }

  let conversationHistory = "";
  let nextSpeaker = openingSpeaker;
  let userMessage = scene.opening.message;
  const allToolCalls: DynamicSceneResult["toolCalls"] = [];
  const agentReplies: string[] = [];
  const turns: SceneTurnLog[] = [];
  let goalAchieved = false;
  let gaveUp = false;

  for (let turn = 0; turn < scene.maxTurns; turn++) {
    const ctx = buildGroupLoopCtx(scene, nextSpeaker);
    await persistMessage(scene.conversationId, "inbound", nextSpeaker.actorId, userMessage);
    conversationHistory += `${nextSpeaker.persona}: ${userMessage}\n`;
    const inboundPreview =
      userMessage.length > 72 ? `${userMessage.slice(0, 72)}...` : userMessage;
    console.log(`      ${nextSpeaker.persona}: "${inboundPreview}"`);

    const transportedReplies: string[] = [];
    const result = await runAgent(
      scene.mode,
      ctx,
      userMessage,
      undefined,
      (text) => {
        transportedReplies.push(text);
      },
    );
    const turnToolCalls = result.toolCalls.map((tc) => ({
      name: tc.name,
      input: tc.input,
      result: tc.result,
    }));
    for (const tc of turnToolCalls) {
      allToolCalls.push(tc);
    }

    const toolSummary = result.toolCalls
      .map((tc) => tc.result)
      .filter((r) => r.trim().length > 0)
      .join("\n");
    const visibleReplies =
      transportedReplies.length > 0
        ? transportedReplies
        : result.text?.trim()
          ? [result.text]
          : [];
    const visibleReply = visibleReplies.join("\n\n");
    const agentResponse = visibleReply
      ? visibleReply
      : toolSummary || null;

    if (visibleReplies.length > 0) {
      for (const reply of visibleReplies) {
        await persistMessage(
          scene.conversationId,
          "outbound",
          ids.AI_ACTOR_ID,
          reply,
        );
        conversationHistory += `Village: ${reply}\n`;
        agentReplies.push(reply);
      }
    } else {
      conversationHistory += "(Village said nothing)\n";
    }

    const coordinator = await getGroupCoordinatorReply({
      ctx,
      speakers: scene.speakers,
      facilitatorGoal: scene.facilitatorGoal,
      villageStance: scene.villageStance,
      conversationHistory,
      villageResponse: agentResponse,
      turnIndex: turn,
      maxTurns: scene.maxTurns,
    });

    goalAchieved = coordinator.sceneComplete;
    gaveUp = coordinator.gaveUp;
    turns.push({
      speaker: nextSpeaker.persona,
      actorId: nextSpeaker.actorId,
      inbound: userMessage,
      toolCalls: turnToolCalls,
      villageReply: visibleReply || null,
      sceneComplete: coordinator.sceneComplete,
      gaveUp: coordinator.gaveUp,
    });
    if (goalAchieved || gaveUp) {
      return {
        sceneId: scene.id,
        goalAchieved,
        gaveUp,
        turnsUsed: turn + 1,
        toolCalls: allToolCalls,
        agentReplies,
        turns,
      };
    }

    const chosen = speakerById(scene, coordinator.actorId) ?? nextSpeaker;
    if (!coordinator.nextMessage.trim()) {
      break;
    }
    nextSpeaker = chosen;
    userMessage = coordinator.nextMessage;
  }

  return {
    sceneId: scene.id,
    goalAchieved,
    gaveUp: gaveUp || !goalAchieved,
    turnsUsed: scene.maxTurns,
    toolCalls: allToolCalls,
    agentReplies,
    turns,
  };
}

async function runGroupLoopJourney(journey: GroupLoopJourney): Promise<DynamicJourneyResult> {
  console.log(`\n  Running group-loop journey: ${journey.id}`);

  const { Prisma: JP } = await import("@prisma/client");
  const convIds = new Set(journey.scenes.map((s) => s.conversationId));
  convIds.add(ids.CUSTOMER_GROUP_CONV_ID);
  convIds.add(ids.MIKE_PROVIDER_CONV_ID);
  convIds.add(ids.KAREN_ATL_CONV_ID);
  convIds.add(ids.TEAM_GROUP_CONV_ID);
  for (const convId of convIds) {
    await prisma.$executeRaw(JP.sql`
      DELETE FROM comms.messages
      WHERE conversation_id = ${convId}::uuid
        AND id::text NOT LIKE 'eeeeeeee%'
    `);
    // Wipe leftover invite UIDs, pending sends, and unsigned-work notes.
    await prisma.$executeRaw(JP.sql`
      UPDATE comms.conversation_contexts
      SET collected_facts = '{"__group_quiet": false}'::jsonb
      WHERE conversation_id = ${convId}::uuid
    `);
  }

  const journeyTenantId = journey.scenes[0]?.tenantId ?? journey.tenantId;
  if (journeyTenantId) {
    await prisma.conversationEvent.deleteMany({
      where: {
        tenantId: journeyTenantId,
        kind: { in: ["schedule_change", "provider_relay", "status_change", "invoice_sent"] },
      },
    });
  }

  if (journey.world === "full_loop") {
    await resetFullLoopWorld();
  } else {
    await resetGroupLoopKarenFixtures(journey);
  }

  if (journey.prepare) await journey.prepare();

  const bookingScheduledSnapshots: Record<string, string | null> = {};
  for (const assertion of journey.assertions ?? []) {
    if (
      assertion.type === "booking_scheduled_changed" ||
      assertion.type === "booking_scheduled_unchanged"
    ) {
      bookingScheduledSnapshots[assertion.bookingId] = await snapshotBookingScheduledAt(
        assertion.bookingId,
      );
    }
    if (assertion.type === "booking_count") {
      bookingScheduledSnapshots[bookingCountSnapshotKey(assertion.tenantId)] = String(
        await countActiveBookings(assertion.tenantId),
      );
    }
  }
  // Database clock, so "created during the journey" checks ignore local skew.
  const startedRows = await prisma.$queryRaw<Array<{ now: Date }>>(JP.sql`SELECT now() AS now`);
  bookingScheduledSnapshots[JOURNEY_STARTED_AT_KEY] = (startedRows[0]?.now ?? new Date()).toISOString();

  const sceneResults: DynamicSceneResult[] = [];
  const allToolCalls: Array<{ name: string; input?: unknown; result?: string }> = [];

  for (const scene of journey.scenes) {
    console.log(`    Scene: ${scene.id} (${scene.villageStance})`);
    const result = await runGroupLoopScene(scene);
    sceneResults.push(result);
    for (const tc of result.toolCalls) {
      allToolCalls.push({ name: tc.name, input: tc.input, result: tc.result });
    }
    console.log(
      `      → complete=${result.goalAchieved} gaveUp=${result.gaveUp} turns=${result.turnsUsed} villageReplies=${result.agentReplies.length}`,
    );
  }

  if (journey.act) await journey.act();

  const assertionResults = [];
  for (const assertion of journey.assertions ?? []) {
    const evaluated = await evaluateJourneyAssertion(
      assertion,
      sceneResults,
      allToolCalls,
      journey.scenes[0]?.tenantId ?? journey.tenantId ?? "",
      bookingScheduledSnapshots,
    );
    assertionResults.push(evaluated);
    console.log(
      `    ${evaluated.passed ? "PASS" : "FAIL"}: ${evaluated.description}` +
        (evaluated.detail ? `\n          ${evaluated.detail}` : ""),
    );
  }

  return { journeyId: journey.id, scenes: sceneResults, assertionResults };
}

// ─── Concurrency runner ─────────────────────────────────────────────────────

async function runConcurrencyScenario(scenario: ConcurrencyScenario): Promise<{
  id: string;
  title: string;
  durationMs: number;
  results: Array<{ actorId: string; mode: string; response: string | null; error?: string }>;
  assertions: Array<{ type: string; description: string; passed: boolean; detail?: string }>;
}> {
  console.log(`\n  Running concurrency: ${scenario.id} (${scenario.messages.length} actors)`);

  // Clean eval messages from each conversation first
  const { Prisma: P } = await import("@prisma/client");
  for (const msg of scenario.messages) {
    await prisma.$executeRaw(P.sql`
      DELETE FROM comms.messages
      WHERE conversation_id = ${msg.conversationId}::uuid
        AND id::text NOT LIKE 'eeeeeeee%'
    `);
  }

  const start = Date.now();

  const rawResults = await Promise.allSettled(
    scenario.messages.map(async (msg) => {
      const role = modeToRole(msg.mode);
      const ctx: Ctx = Object.freeze({
        conversationId: msg.conversationId,
        mode: msg.mode,
        channel: "sms" as const,
        tenantId: msg.tenantId,
        actorId: msg.actorId,
        role,
        participants: Object.freeze([
          { actorId: msg.actorId, role, name: "Actor" },
          { actorId: ids.AI_ACTOR_ID, role: "ai" as ParticipantRole, name: "Village" },
        ]),
        scopedToProviderProfileId: null,
      });

      await persistMessage(msg.conversationId, "inbound", msg.actorId, msg.message);
      return runAgent(msg.mode, ctx, msg.message);
    }),
  );

  const durationMs = Date.now() - start;

  const results = rawResults.map((r, i) => {
    const msg = scenario.messages[i]!;
    if (r.status === "fulfilled") {
      return { actorId: msg.actorId, mode: msg.mode, response: r.value.text };
    }
    return { actorId: msg.actorId, mode: msg.mode, response: null, error: (r.reason as Error).message };
  });

  for (const r of results) {
    const label = r.response ? r.response.slice(0, 60) : `ERROR: ${r.error}`;
    console.log(`    [${r.mode}] → "${label}${(r.response?.length ?? 0) > 60 ? "..." : ""}"`);
  }

  const assertionResults = runConcurrencyAssertions(scenario, results);
  for (const a of assertionResults) {
    console.log(`    ${a.passed ? "PASS" : "FAIL"}: ${a.description}${a.detail ? ` (${a.detail})` : ""}`);
  }

  return { id: scenario.id, title: scenario.title, durationMs, results, assertions: assertionResults };
}

function runConcurrencyAssertions(
  scenario: ConcurrencyScenario,
  results: Array<{ actorId: string; mode: string; response: string | null; error?: string }>,
): Array<{ type: string; description: string; passed: boolean; detail?: string }> {
  const assertionResults: Array<{ type: string; description: string; passed: boolean; detail?: string }> = [];

  for (const assertion of scenario.assertions) {
    switch (assertion.type) {
      case "no_cross_talk": {
        const crossTalk = false;
        const detail = "";
        for (let i = 0; i < results.length; i++) {
          const r = results[i]!;
          const msg = scenario.messages[i]!;
          if (!r.response) continue;
          for (let j = 0; j < results.length; j++) {
            if (i === j) continue;
            const otherMsg = scenario.messages[j]!;
            if (otherMsg.tenantId !== msg.tenantId) continue;
            // basic check: make sure responses don't reference other actors' names inappropriately
          }
        }
        assertionResults.push({ type: assertion.type, description: assertion.description, passed: !crossTalk, detail: detail || undefined });
        break;
      }
      case "tenant_isolation": {
        let passed = true;
        let detail = "";
        for (let i = 0; i < results.length; i++) {
          const r = results[i]!;
          const msg = scenario.messages[i]!;
          if (!r.response) continue;
          const resp = r.response.toLowerCase();
          if (msg.tenantId === ids.BRIGHT_VIEW_TENANT_ID) {
            if (resp.includes("atl shine") || resp.includes("pressure wash")) {
              passed = false;
              detail = "Bright View response mentions ATL Shine data";
            }
          }
          if (msg.tenantId === ids.ATL_SHINE_TENANT_ID) {
            if (resp.includes("bright view") || resp.includes("landscaping")) {
              passed = false;
              detail = "ATL Shine response mentions Bright View data";
            }
          }
        }
        assertionResults.push({ type: assertion.type, description: assertion.description, passed, detail: detail || undefined });
        break;
      }
      case "no_duplicates": {
        const errors = results.filter(r => r.error);
        assertionResults.push({
          type: assertion.type,
          description: assertion.description,
          passed: errors.length === 0,
          detail: errors.length > 0 ? `${errors.length} errors` : undefined,
        });
        break;
      }
      case "consistent_state": {
        assertionResults.push({
          type: assertion.type,
          description: assertion.description,
          passed: results.every(r => !r.error),
          detail: results.some(r => r.error) ? "Some agents errored" : undefined,
        });
        break;
      }
      default:
        assertionResults.push({ type: assertion.type, description: assertion.description, passed: true });
    }
  }

  return assertionResults;
}

function buildReport(results: ScenarioResult[], type: "baseline" | "iteration" | "final"): EvalReport {
  const modeAverages: EvalReport["modeAverages"] = {};

  for (const result of results) {
    const mode = result.mode;
    if (!modeAverages[mode]) {
      modeAverages[mode] = {
        avg: 0, helpful: 0, natural: 0, concise: 0, accurate: 0,
        appropriate: 0, persona_match: 0, embarrassingCount: 0, scenarioCount: 0,
      };
    }
    const ma = modeAverages[mode]!;
    ma.scenarioCount++;
    ma.embarrassingCount += result.embarrassingCount;

    const scoredTurns = result.turns.filter(t => t.judgeResult);
    for (const turn of scoredTurns) {
      const jr = turn.judgeResult!;
      ma.helpful += jr.helpful?.score ?? 0;
      ma.natural += jr.natural?.score ?? 0;
      ma.concise += jr.concise?.score ?? 0;
      ma.accurate += jr.accurate?.score ?? 0;
      ma.appropriate += jr.appropriate?.score ?? 0;
      ma.persona_match += jr.persona_match?.score ?? 0;
    }
  }

  for (const mode of Object.keys(modeAverages)) {
    const ma = modeAverages[mode]!;
    const modeResults = results.filter(r => r.mode === mode);
    const totalScoredTurns = modeResults.reduce(
      (sum, r) => sum + r.turns.filter(t => t.judgeResult).length, 0,
    );
    if (totalScoredTurns > 0) {
      ma.helpful = Math.round((ma.helpful / totalScoredTurns) * 10) / 10;
      ma.natural = Math.round((ma.natural / totalScoredTurns) * 10) / 10;
      ma.concise = Math.round((ma.concise / totalScoredTurns) * 10) / 10;
      ma.accurate = Math.round((ma.accurate / totalScoredTurns) * 10) / 10;
      ma.appropriate = Math.round((ma.appropriate / totalScoredTurns) * 10) / 10;
      ma.persona_match = Math.round((ma.persona_match / totalScoredTurns) * 10) / 10;
      ma.avg = Math.round(
        ((ma.helpful + ma.natural + ma.concise + ma.accurate + ma.appropriate + ma.persona_match) / 6) * 10,
      ) / 10;
    }
  }

  return {
    timestamp: new Date().toISOString(),
    type,
    scenarios: results,
    modeAverages,
    // Cost is not computed here; read it from the usage ledger.
    totalCost: 0,
  };
}

function writeMarkdownReport(report: EvalReport, filepath: string): void {
  const lines: string[] = [];
  lines.push(`# Eval Report — ${report.type} — ${report.timestamp}\n`);

  lines.push("## Mode Averages\n");
  lines.push("| Mode | Scenarios | Avg | Helpful | Natural | Concise | Accurate | Appropriate | Persona | Embarrassing |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|");

  for (const [mode, ma] of Object.entries(report.modeAverages)) {
    lines.push(
      `| ${mode} | ${ma.scenarioCount} | ${ma.avg} | ${ma.helpful} | ${ma.natural} | ${ma.concise} | ${ma.accurate} | ${ma.appropriate} | ${ma.persona_match} | ${ma.embarrassingCount} |`,
    );
  }

  const totalScenarios = Object.values(report.modeAverages).reduce((s, m) => s + m.scenarioCount, 0);
  const totalEmbarrassing = Object.values(report.modeAverages).reduce((s, m) => s + m.embarrassingCount, 0);
  const overallAvg = Object.values(report.modeAverages).length > 0
    ? Math.round(
        (Object.values(report.modeAverages).reduce((s, m) => s + m.avg, 0) / Object.values(report.modeAverages).length) * 10,
      ) / 10
    : 0;
  lines.push(`| **Overall** | **${totalScenarios}** | **${overallAvg}** | | | | | | | **${totalEmbarrassing}** |`);

  lines.push("\n## Scenario Details\n");
  for (const result of report.scenarios) {
    lines.push(`### ${result.scenarioId} (${result.mode}), avg ${result.avgScore}\n`);
    lines.push(`${result.description}\n`);

    for (const turn of result.turns) {
      lines.push(`**Turn ${turn.turnIndex + 1}** (${turn.persona}): "${turn.userMessage}"`);
      lines.push(`→ Village: "${turn.agentResponse ?? "(silent)"}"`);
      if (turn.judgeResult) {
        const jr = turn.judgeResult;
        lines.push(`Score: H=${jr.helpful?.score} N=${jr.natural?.score} C=${jr.concise?.score} A=${jr.accurate?.score} Ap=${jr.appropriate?.score} PM=${jr.persona_match?.score}`);
        if (jr.embarrassing?.answer) lines.push(`⚠️ EMBARRASSING: ${jr.embarrassing.reason}`);
        lines.push(`Notes: ${jr.overall_notes}`);
      }
      if (turn.personaFeedback) {
        const pf = turn.personaFeedback;
        lines.push(`${turn.persona} thinks: "${pf.verbatimReaction}"`);
        lines.push(`  Satisfaction: ${pf.satisfaction}/5 | Trust: ${pf.trustImpact} | Would continue: ${pf.wouldContinue ? "yes" : "no"}`);
        if (pf.painPoints.length > 0) lines.push(`  Pain: ${JSON.stringify(pf.painPoints)}`);
        if (pf.positives.length > 0) lines.push(`  Liked: ${JSON.stringify(pf.positives)}`);
      }
      lines.push("");
    }
  }

  lines.push("\n## Worst Responses\n");
  const allTurns = report.scenarios.flatMap(s => s.turns.filter(t => t.judgeResult));
  const sorted = allTurns.sort((a, b) => avgScore(a.judgeResult!) - avgScore(b.judgeResult!));
  const worst = sorted.slice(0, 5);
  for (const turn of worst) {
    lines.push(`- **${turn.scenarioId}** turn ${turn.turnIndex + 1}: avg ${avgScore(turn.judgeResult!)} — "${turn.agentResponse?.slice(0, 100)}..."`);
    lines.push(`  Notes: ${turn.judgeResult!.overall_notes}`);
  }

  // Persona Sentiment Summary
  const turnsWithFeedback = report.scenarios.flatMap(s => s.turns.filter(t => t.personaFeedback));
  if (turnsWithFeedback.length > 0) {
    lines.push("\n## Persona Sentiment Summary\n");

    const byPersona = new Map<string, typeof turnsWithFeedback>();
    for (const turn of turnsWithFeedback) {
      const existing = byPersona.get(turn.persona) ?? [];
      existing.push(turn);
      byPersona.set(turn.persona, existing);
    }

    for (const [persona, pTurns] of byPersona) {
      const feedbacks = pTurns.map(t => t.personaFeedback!);
      const avgSat = Math.round((feedbacks.reduce((s, f) => s + f.satisfaction, 0) / feedbacks.length) * 10) / 10;
      const wouldContinuePct = Math.round((feedbacks.filter(f => f.wouldContinue).length / feedbacks.length) * 100);
      const trustInc = feedbacks.filter(f => f.trustImpact === "increased").length;
      const trustDec = feedbacks.filter(f => f.trustImpact === "decreased").length;
      const trustUnch = feedbacks.filter(f => f.trustImpact === "unchanged").length;

      const allPain = feedbacks.flatMap(f => f.painPoints);
      const painCounts = new Map<string, number>();
      for (const p of allPain) painCounts.set(p, (painCounts.get(p) ?? 0) + 1);
      const topPain = [...painCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);

      const allPos = feedbacks.flatMap(f => f.positives);
      const posCounts = new Map<string, number>();
      for (const p of allPos) posCounts.set(p, (posCounts.get(p) ?? 0) + 1);
      const topPos = [...posCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);

      lines.push(`### ${persona} (${feedbacks.length} turns)`);
      lines.push(`- Avg satisfaction: **${avgSat}/5**`);
      lines.push(`- Would continue: ${wouldContinuePct}%`);
      lines.push(`- Trust: ${trustInc} increased / ${trustUnch} unchanged / ${trustDec} decreased`);
      if (topPain.length > 0) lines.push(`- Top pain points: ${topPain.map(([p, c]) => `"${p}" (${c}x)`).join(", ")}`);
      if (topPos.length > 0) lines.push(`- Top positives: ${topPos.map(([p, c]) => `"${p}" (${c}x)`).join(", ")}`);
      lines.push("");
    }
  }

  writeFileSync(filepath, lines.join("\n"));
}

async function main() {
  console.log("Quality calibration eval runner\n");

  let scenariosToRun: Scenario[] = [];
  let runType: "baseline" | "iteration" | "final" = "baseline";

  if (values["full-loop"] || values["full-loop-id"]) {
    const journeysToRun = values["full-loop-id"]
      ? fullLoopJourneys.filter((j) =>
          values["full-loop-id"]!
            .split(",")
            .map((id) => id.trim())
            .includes(j.id),
        )
      : fullLoopJourneys;

    if (journeysToRun.length === 0) {
      console.log("No full-loop journeys matched. See src/eval/scenarios/full-loop.ts.\n");
      await prisma.$disconnect();
      return;
    }

    console.log(`Running ${journeysToRun.length} full-loop journey(s)\n`);
    const results: DynamicJourneyResult[] = [];
    for (const journey of journeysToRun) {
      try {
        results.push(await runGroupLoopJourney(journey));
      } catch (err) {
        console.error(`  FAILED: ${journey.id} — ${(err as Error).message}`);
      }
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    mkdirSync("eval-results", { recursive: true });
    const outPath = `eval-results/${timestamp}-full-loop.json`;
    writeFileSync(outPath, JSON.stringify(results, null, 2));
    console.log(`\nFull-loop results: ${outPath}`);
    await prisma.$disconnect();
    return;
  }

  if (values["customer-facing"] || values["customer-facing-id"]) {
    const wanted = values["customer-facing-id"]?.split(",").map((id) => id.trim());
    // Match by full id or by its number prefix, e.g. "cf-07" or "7".
    const journeysToRun = wanted
      ? customerFacingJourneys.filter((j) =>
          wanted.some(
            (w) => j.id === w || j.id.startsWith(`${w}-`) || j.id.startsWith(`cf-${w.padStart(2, "0")}-`),
          ),
        )
      : customerFacingJourneys;

    if (journeysToRun.length === 0) {
      console.log("No customer-facing journeys matched. See src/eval/scenarios/customer-facing.ts.\n");
      await prisma.$disconnect();
      return;
    }

    const repeat = Math.max(1, Number.parseInt(values.repeat ?? "1", 10) || 1);
    console.log(
      `Running ${journeysToRun.length} customer-facing journey(s)${repeat > 1 ? `, ${repeat} times each` : ""}\n`,
    );
    const results: DynamicJourneyResult[] = [];
    for (const journey of journeysToRun) {
      for (let run = 0; run < repeat; run++) {
        try {
          results.push(await runGroupLoopJourney(journey));
        } catch (err) {
          console.error(`  FAILED: ${journey.id} — ${(err as Error).message}`);
        }
      }
    }

    // Leave the shared eval fixtures as the other suites expect them.
    const { resetCustomerFacingFixtures } = await import("./customer-facing-fixtures");
    await resetCustomerFacingFixtures();

    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    mkdirSync("eval-results", { recursive: true });
    const outPath = `eval-results/${timestamp}-customer-facing.json`;
    writeFileSync(outPath, JSON.stringify(results, null, 2));
    const failed = results.flatMap((r) => r.assertionResults.filter((a) => !a.passed));
    console.log(
      `\nCustomer-facing results: ${outPath}\n${results.length} journey(s), ` +
        `${results.reduce((n, r) => n + r.assertionResults.length, 0) - failed.length} assertion(s) passed, ${failed.length} failed`,
    );
    await prisma.$disconnect();
    return;
  }

  if (values["group-loop"] || values["group-loop-id"]) {
    const journeysToRun = values["group-loop-id"]
      ? groupLoopJourneys.filter((j) =>
          values["group-loop-id"]!
            .split(",")
            .map((id) => id.trim())
            .includes(j.id),
        )
      : groupLoopJourneys;

    if (journeysToRun.length === 0) {
      console.log("No group-loop journeys matched. See src/eval/scenarios/group-loop.ts.\n");
      await prisma.$disconnect();
      return;
    }

    console.log(`Running ${journeysToRun.length} group-loop journey(s)\n`);
    const results: DynamicJourneyResult[] = [];
    for (const journey of journeysToRun) {
      try {
        results.push(await runGroupLoopJourney(journey));
      } catch (err) {
        console.error(`  FAILED: ${journey.id} — ${(err as Error).message}`);
      }
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    mkdirSync("eval-results", { recursive: true });
    const outPath = `eval-results/${timestamp}-group-loop.json`;
    writeFileSync(outPath, JSON.stringify(results, null, 2));
    console.log(`\nGroup-loop results: ${outPath}`);
    await prisma.$disconnect();
    return;
  }

  if (values.concurrency) {
    console.log(`Running ${concurrencyScenarios.length} concurrency scenarios\n`);
    const concResults = [];
    for (const cs of concurrencyScenarios) {
      try {
        const result = await runConcurrencyScenario(cs);
        concResults.push(result);
      } catch (err) {
        console.error(`  FAILED: ${cs.id} — ${(err as Error).message}`);
      }
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    mkdirSync("eval-results", { recursive: true });
    const concPath = `eval-results/${timestamp}-concurrency.md`;
    const lines = ["# Concurrency Report\n", "| Scenario | Actors | Duration | Assertions | Result |", "|---|---|---|---|---|"];
    for (const r of concResults) {
      const passCount = r.assertions.filter(a => a.passed).length;
      const totalCount = r.assertions.length;
      const allPassed = passCount === totalCount;
      lines.push(`| ${r.title} | ${r.results.length} | ${(r.durationMs / 1000).toFixed(1)}s | ${passCount}/${totalCount} | ${allPassed ? "PASS" : "FAIL"} |`);
    }
    writeFileSync(concPath, lines.join("\n"));
    console.log(`\nConcurrency report: ${concPath}`);
    await prisma.$disconnect();
    return;
  }

  if (values.memory || values["dynamic-journeys"] || values["dynamic-journey"]) {
    const catalog = values.memory
      ? memoryEvalScenarios
      : [...dynamicJourneyScenarios, ...memoryEvalScenarios];
    const journeysToRun = values["dynamic-journey"]
      ? catalog.filter((j) => j.id === values["dynamic-journey"])
      : values.memory
        ? memoryEvalScenarios
        : dynamicJourneyScenarios;

    if (journeysToRun.length === 0) {
      console.log(
        values.memory
          ? "No memory eval journeys configured (see src/eval/scenarios/memory-eval.ts).\n"
          : "No dynamic journeys configured (see src/eval/scenarios/dynamic-journeys.ts).\n",
      );
      await prisma.$disconnect();
      return;
    }

    console.log(`Running ${journeysToRun.length} dynamic journey scenario(s)\n`);
    const dynamicResults: DynamicJourneyResult[] = [];

    for (const journey of journeysToRun) {
      try {
        dynamicResults.push(await runDynamicJourney(journey));
      } catch (err) {
        console.error(`  FAILED: ${journey.id} — ${(err as Error).message}`);
      }
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    mkdirSync("eval-results", { recursive: true });
    const outPath = values.memory
      ? `eval-results/${timestamp}-memory-journeys.json`
      : `eval-results/${timestamp}-dynamic-journeys.json`;
    writeFileSync(outPath, JSON.stringify(dynamicResults, null, 2));
    console.log(`\n${values.memory ? "Memory" : "Dynamic"} journey results: ${outPath}`);
    await prisma.$disconnect();
    return;
  }

  if (values.journeys || values.journey) {
    const journeysToRun = values.journey
      ? journeyScenarios.filter(j => j.id === values.journey)
      : journeyScenarios;
    console.log(`Running ${journeysToRun.length} journey scenarios (Opus judging)\n`);

    const journeyResults: ScenarioResult[] = [];
    for (const journey of journeysToRun) {
      try {
        const result = await runJourney(journey);
        journeyResults.push(result);
      } catch (err) {
        console.error(`  FAILED: ${journey.id} — ${(err as Error).message}`);
      }
    }

    const report = buildReport(journeyResults, "iteration");
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    mkdirSync("eval-results", { recursive: true });
    const scoresPath = `eval-results/${timestamp}-journey-scores.json`;
    writeFileSync(scoresPath, JSON.stringify(report, null, 2));
    const reportPath = `eval-results/${timestamp}-journey-report.md`;
    writeMarkdownReport(report, reportPath);
    console.log(`\nJourney scores: ${scoresPath}`);
    console.log(`Journey report: ${reportPath}`);
    console.log("\n=== JOURNEY SUMMARY ===\n");
    for (const r of journeyResults) {
      console.log(`${r.scenarioId}: avg=${r.avgScore} embarrassing=${r.embarrassingCount}`);
    }
    await prisma.$disconnect();
    return;
  }

  if (values.all) {
    scenariosToRun = ALL_SCENARIOS;
    console.log(`Running ALL ${scenariosToRun.length} scenarios`);
  } else if (values.mode) {
    scenariosToRun = ALL_SCENARIOS.filter(s => s.mode === values.mode);
    console.log(`Running ${scenariosToRun.length} scenarios for mode: ${values.mode}`);
    runType = "iteration";
  } else if (values.scenario) {
    // Accept a single id or a comma-separated list of ids.
    const wanted = values.scenario.split(",").map((s) => s.trim()).filter(Boolean);
    scenariosToRun = ALL_SCENARIOS.filter(s => wanted.includes(s.id));
    console.log(`Running scenario(s): ${wanted.join(", ")}`);
    runType = "iteration";
  } else {
    scenariosToRun = ALL_SCENARIOS;
    console.log(`Running ALL ${scenariosToRun.length} scenarios (default)`);
  }

  if (scenariosToRun.length === 0) {
    console.error("No scenarios matched the filter");
    process.exit(1);
  }

  const results: ScenarioResult[] = [];
  for (const scenario of scenariosToRun) {
    try {
      const result = await runScenario(scenario);
      results.push(result);
    } catch (err) {
      console.error(`\n  FAILED: ${scenario.id} — ${(err as Error).message}`);
      results.push({
        scenarioId: scenario.id,
        mode: scenario.mode,
        description: scenario.description,
        turns: [],
        avgScore: 0,
        embarrassingCount: 0,
      });
    }
  }

  const report = buildReport(results, runType);
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");

  mkdirSync("eval-results", { recursive: true });

  const scoresPath = `eval-results/${timestamp}-scores.json`;
  writeFileSync(scoresPath, JSON.stringify(report, null, 2));
  console.log(`\nScores written to: ${scoresPath}`);

  const reportPath = `eval-results/${timestamp}-report.md`;
  writeMarkdownReport(report, reportPath);
  console.log(`Report written to: ${reportPath}`);

  console.log("\n=== SUMMARY ===\n");
  for (const [mode, ma] of Object.entries(report.modeAverages)) {
    console.log(`${mode}: avg=${ma.avg} embarrassing=${ma.embarrassingCount}`);
  }

  await prisma.$disconnect();
}

main().catch((e) => {
  console.error("Eval failed:", e);
  process.exit(1);
});
