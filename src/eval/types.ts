import type { ConversationMode } from "@prisma/client";
import type { InboxDelegateContext } from "@/lib/inbox/delegate-context";

export type Dimension = "helpful" | "natural" | "concise" | "accurate" | "appropriate" | "persona_match";

export type DimensionScore = {
  quote: string;
  reasoning: string;
  score: number;
};

export type JudgeResult = {
  helpful: DimensionScore;
  natural: DimensionScore;
  concise: DimensionScore;
  accurate: DimensionScore;
  appropriate: DimensionScore;
  persona_match: DimensionScore;
  embarrassing: { answer: boolean; reason: string };
  overall_notes: string;
};

export type PersonaFeedback = {
  satisfaction: number;
  wouldContinue: boolean;
  verbatimReaction: string;
  painPoints: string[];
  positives: string[];
  trustImpact: "increased" | "unchanged" | "decreased";
  internalMonologue: string;
};

export type JourneyJudgeResult = JudgeResult & {
  continuity?: DimensionScore;
  warmth_on_first_contact?: DimensionScore;
};

export type ScenarioTurn = {
  sender: "homeowner" | "provider" | "crew" | "parent" | "customer";
  message: string;
  expectToolCall?: string;
  minScore?: Partial<Record<Dimension, number>>;
};

export type Scenario = {
  id: string;
  mode: ConversationMode;
  description: string;
  persona: string;
  personaDescription: string;
  setup: {
    tenantId: string;
    actorId: string;
    conversationId: string;
    providerProfileId?: string;
  };
  inboxContext?: InboxDelegateContext;
  turns: ScenarioTurn[];
};

export type JourneyStep = {
  mode: ConversationMode;
  channel: "sms" | "email";
  persona: string;
  personaDescription: string;
  actorId: string;
  conversationId: string;
  tenantId: string;
  message: string;
  expectMemoryEntry?: string;
  expectConversationEvent?: string;
  expectBookingStatus?: string;
};

export type Journey = {
  id: string;
  title: string;
  description: string;
  steps: JourneyStep[];
};

export type DynamicScene = {
  id: string;
  mode: ConversationMode;
  channel: "sms" | "email";
  persona: string;
  personaDescription: string;
  actorId: string;
  conversationId: string;
  tenantId: string;
  goal: string;
  openingMessage: string;
  maxTurnsPerScene: number;
  inboxContext?: InboxDelegateContext;
};

export type DynamicJourney = {
  id: string;
  title: string;
  description: string;
  scenes: DynamicScene[];
  assertions?: JourneyAssertion[];
};

export type JourneyAssertion =
  | { type: "tool_called"; toolName: string; sceneId?: string; description?: string }
  | {
      type: "tool_called_with";
      toolName: string;
      /** Shallow match: each key on the tool input must equal this value. */
      inputIncludes: Record<string, unknown>;
      sceneId?: string;
      description?: string;
    }
  | { type: "tool_not_called"; toolName: string; sceneId?: string; description?: string }
  | {
      type: "tool_call_count";
      toolName: string;
      count: number;
      sceneId?: string;
      description?: string;
    }
  /** Tool ran and its result looks like a completed write (OK: / delivered / cancelled), not FAILED or a confirm prompt. */
  | {
      type: "tool_succeeded";
      toolName: string;
      /** Optional: result must include this substring (case-insensitive). */
      resultIncludes?: string;
      sceneId?: string;
      description?: string;
    }
  | { type: "booking_status"; bookingId: string; status: string; description?: string }
  | { type: "booking_scheduled_changed"; bookingId: string; description?: string }
  | { type: "conversation_event"; kind: string; description?: string }
  | {
      type: "message_posted";
      direction: "inbound" | "outbound";
      minCount?: number;
      description?: string;
      conversationId?: string;
      customerActorId?: string;
      tenantId?: string;
      mode?: ConversationMode;
    }
  | { type: "goal_achieved"; description?: string }
  | { type: "no_giveup"; description?: string }
  /** Active CustomerMemoryEntry content includes substring (case-insensitive). DB-primary for CI. */
  | {
      type: "memory_recall";
      customerActorId: string;
      tenantId: string;
      mustInclude: string;
      description?: string;
    }
  /** Last agent reply in scene results mentions substring (case-insensitive). LLM-flaky; prefer memory_recall. */
  | { type: "reply_mentions"; mustInclude: string; description?: string }
  /** No active BusinessDirective content matches (case-insensitive). Contamination guard. */
  | {
      type: "no_business_directive";
      tenantId: string;
      contentMustNotMatch?: string;
      description?: string;
    }
  /** Active memory entries (optionally filtered by content) have the expected writtenBy. */
  | {
      type: "memory_written_by";
      customerActorId: string;
      tenantId: string;
      expectWrittenBy: "customer" | "provider" | "system";
      contentMustInclude?: string;
      description?: string;
    }
  /** Active (validUntil null) entries include current fact and exclude superseded text. */
  | {
      type: "memory_current_only";
      tenantId: string;
      customerActorId: string;
      mustInclude: string;
      mustNotInclude: string;
      description?: string;
    }
  /** Count Village outbound texts collected during the scene (not seed rows). */
  | {
      type: "village_outbound_count";
      min?: number;
      max?: number;
      sceneId?: string;
      description?: string;
    }
  // ── Customer-facing evals (src/eval/scenarios/customer-facing.ts) ─────────
  /** Active upcoming bookings for the tenant changed by exactly `delta` during the journey (0 = no duplicate). */
  | { type: "booking_count"; tenantId: string; delta: number; description?: string }
  /** Booking's scheduled_at is the same after the journey as before it. */
  | { type: "booking_scheduled_unchanged"; bookingId: string; description?: string }
  /** Booking's stored wall-clock slot equals this ISO string (wall-clock-as-UTC, e.g. 2026-11-21T09:00:00.000Z). */
  | { type: "booking_scheduled_equals"; bookingId: string; expectedIso: string; description?: string }
  /** No Village outbound text matches the regex (narration, generic service names, false success). */
  | { type: "reply_not_matching"; pattern: string; flags?: string; sceneId?: string; description?: string }
  /** At least one Village outbound text contains the substring (case-insensitive). */
  | { type: "reply_any_mentions"; mustInclude: string; sceneId?: string; description?: string }
  /** Every Village outbound text in scope reads as the expected language (stop-word heuristic, no LLM). */
  | { type: "outbound_language"; language: "es" | "en"; sceneId?: string; description?: string }
  /**
   * Render an automated customer text for a booking with the production query
   * and composer, without queueing or sending it. `expectAbsent` passes when the
   * booking would get no such text at all (e.g. it is cancelled).
   */
  | {
      type: "template_text";
      template: "appointment_confirmation_24h";
      tenantId: string;
      bookingId: string;
      mustInclude?: string;
      mustNotMatch?: string;
      expectAbsent?: boolean;
      description?: string;
    }
  /** Bookings created during the journey have a price, a live service and a real address. */
  | { type: "new_booking_quality"; tenantId: string; description?: string }
  /** Invoices created during the journey for a customer: how many are still open, their total, how many are paid. */
  | {
      type: "invoices_since_start";
      tenantId: string;
      customerNameLike: string;
      expectOpen?: number;
      expectOpenTotalCents?: number;
      expectPaid?: number;
      description?: string;
    }
  /** Outbound messages written to one conversation during the journey (routing checks). */
  | {
      type: "thread_outbound_since_start";
      conversationId: string;
      min?: number;
      max?: number;
      description?: string;
    };

export type GroupSpeakerRole = "homeowner" | "provider" | "crew";

export type GroupSpeaker = {
  persona: string;
  personaDescription: string;
  actorId: string;
  role: GroupSpeakerRole;
  goal: string;
};

/** Two or three people in one thread. Village is scored on silence vs stepping in. */
export type GroupLoopScene = {
  id: string;
  mode: ConversationMode;
  channel: "sms" | "email";
  conversationId: string;
  tenantId: string;
  speakers: GroupSpeaker[];
  opening: { actorId: string; message: string };
  villageStance: "stay_quiet" | "step_in" | "close_loop";
  facilitatorGoal: string;
  maxTurns: number;
};

export type GroupLoopJourney = {
  id: string;
  title: string;
  description: string;
  /** Shared-world isolation. full_loop keeps David and completes Karen's last visit. */
  world?: "full_loop";
  scenes: GroupLoopScene[];
  assertions?: JourneyAssertion[];
  /** Tenant for journeys with no scenes (template / routing checks). */
  tenantId?: string;
  /** Always reset Karen's seed booking to an active Thursday slot before the run. */
  resetKarenBooking?: boolean;
  /** Extra fixture setup, run after the standard reset and before the first scene. */
  prepare?: () => Promise<void>;
  /** Non-conversational step (e.g. a dashboard-triggered notice), run after the scenes and before assertions. */
  act?: () => Promise<void>;
};

/** One human inbound + Village reaction, saved so a wiped DB still has the transcript. */
export type SceneTurnLog = {
  speaker: string;
  actorId: string;
  inbound: string;
  toolCalls: Array<{ name: string; input: unknown; result: string }>;
  villageReply: string | null;
  sceneComplete: boolean;
  gaveUp: boolean;
};

export type DynamicSceneResult = {
  sceneId: string;
  goalAchieved: boolean;
  gaveUp: boolean;
  turnsUsed: number;
  toolCalls: Array<{ name: string; input: unknown; result: string }>;
  /** Outbound agent texts from the scene (for reply_mentions). */
  agentReplies: string[];
  /** Full back-and-forth for group-loop (and any runner that records it). */
  turns?: SceneTurnLog[];
};

export type JourneyAssertionResult = {
  type: string;
  description: string;
  passed: boolean;
  detail?: string;
};

export type DynamicJourneyResult = {
  journeyId: string;
  scenes: DynamicSceneResult[];
  assertionResults: Array<{ type: string; description: string; passed: boolean; detail?: string }>;
};

export type ConcurrencyMessage = {
  mode: ConversationMode;
  actorId: string;
  conversationId: string;
  message: string;
  tenantId: string;
};

export type ConcurrencyScenario = {
  id: string;
  title: string;
  messages: ConcurrencyMessage[];
  assertions: ConcurrencyAssertion[];
};

export type ConcurrencyAssertion = {
  type: "no_cross_talk" | "no_duplicates" | "consistent_state" | "tenant_isolation" | "memory_attribution";
  description: string;
};

export type TurnResult = {
  scenarioId: string;
  turnIndex: number;
  mode: ConversationMode;
  persona: string;
  userMessage: string;
  agentResponse: string | null;
  toolCalls: Array<{ name: string; input: unknown; result: string }>;
  judgeResult?: JudgeResult;
  personaFeedback?: PersonaFeedback;
  durationMs: number;
};

export type ScenarioResult = {
  scenarioId: string;
  mode: ConversationMode;
  description: string;
  turns: TurnResult[];
  avgScore: number;
  embarrassingCount: number;
};

export type EvalReport = {
  timestamp: string;
  type: "baseline" | "iteration" | "final";
  scenarios: ScenarioResult[];
  modeAverages: Record<string, {
    avg: number;
    helpful: number;
    natural: number;
    concise: number;
    accurate: number;
    appropriate: number;
    persona_match: number;
    embarrassingCount: number;
    scenarioCount: number;
  }>;
  totalCost: number;
};
