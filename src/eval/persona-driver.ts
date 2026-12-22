import { callClaude, CLAUDE_MAIN_AGENT } from "@/lib/claude";
import type { Ctx } from "@/lib/resolver";

export type PersonaDriverReply = {
  nextMessage: string;
  goalAchieved: boolean;
  gaveUp: boolean;
};

const DRIVER_SYSTEM = `You are simulating a real person texting with a home services assistant. You have a GOAL for this scene. After each assistant reply, decide your NEXT message.

Rules:
- Stay in character. Use natural texting style.
- If the goal is fully achieved, set goalAchieved=true and nextMessage can be a brief thanks or empty string.
- If you're frustrated and would stop, set gaveUp=true.
- Do not role-play as the assistant. Only output the customer's next message.
- Return JSON only: {"nextMessage":"...","goalAchieved":false,"gaveUp":false}`;

/** Produce the persona's next turn and whether the scene goal is met. */
export async function getPersonaReply(opts: {
  ctx: Ctx;
  persona: string;
  personaDescription: string;
  goal: string;
  conversationHistory: string;
  agentResponse: string;
  turnIndex: number;
  maxTurns: number;
}): Promise<PersonaDriverReply> {
  const prompt = `# Persona
${opts.personaDescription}

# Goal for this scene
${opts.goal}

# Conversation so far
${opts.conversationHistory}

# Assistant just said
"${opts.agentResponse}"

Turn ${opts.turnIndex + 1} of ${opts.maxTurns}.

Return JSON with nextMessage, goalAchieved, gaveUp.`;

  try {
    const result = await callClaude({
      model: CLAUDE_MAIN_AGENT,
      system: DRIVER_SYSTEM,
      messages: [{ role: "user", content: prompt }],
      ctx: opts.ctx,
      purpose: "classifier",
      maxTokens: 256,
    });

    const raw = (result.content ?? "{}").trim()
      .replace(/^```(?:json)?\n?/, "")
      .replace(/\n?```$/, "");
    const parsed = JSON.parse(raw) as Partial<PersonaDriverReply>;

    return {
      nextMessage: typeof parsed.nextMessage === "string" ? parsed.nextMessage : "ok",
      goalAchieved: parsed.goalAchieved === true,
      gaveUp: parsed.gaveUp === true,
    };
  } catch {
    return { nextMessage: "ok", goalAchieved: false, gaveUp: opts.turnIndex + 1 >= opts.maxTurns };
  }
}

export type GroupCoordinatorReply = {
  actorId: string;
  nextMessage: string;
  sceneComplete: boolean;
  gaveUp: boolean;
};

const COORDINATOR_SYSTEM = `You are directing a group text between real people. Village (the assistant) may have replied or stayed silent.

Pick WHO texts next and WHAT they say.

Rules:
- Only pick a speaker from the named list. Use their actorId exactly.
- Stay in that person's voice. Short texts. No stage directions.
- Advance the scene goal. Do not stall or repeat the last line.
- If the humans would keep talking to each other without addressing Village, do that.
- If someone would ask Village to confirm, book, invoice, or settle a disagreement, do that in their voice.
- If the scene goal is done, set sceneComplete=true. nextMessage can be empty.
- If a person would give up on Village, set gaveUp=true.
- Return JSON only: {"actorId":"...","nextMessage":"...","sceneComplete":false,"gaveUp":false}`;

export function parseGroupCoordinatorReply(
  raw: string,
  allowedActorIds: string[],
): GroupCoordinatorReply | null {
  try {
    const cleaned = raw.trim().replace(/^```(?:json)?\n?/, "").replace(/\n?```$/, "");
    const parsed = JSON.parse(cleaned) as Partial<GroupCoordinatorReply>;
    if (typeof parsed.actorId !== "string" || !allowedActorIds.includes(parsed.actorId)) {
      return null;
    }
    return {
      actorId: parsed.actorId,
      nextMessage: typeof parsed.nextMessage === "string" ? parsed.nextMessage : "",
      sceneComplete: parsed.sceneComplete === true,
      gaveUp: parsed.gaveUp === true,
    };
  } catch {
    return null;
  }
}

/** Pick the next human speaker and line after Village replies or stays quiet. */
export async function getGroupCoordinatorReply(opts: {
  ctx: Ctx;
  speakers: Array<{ persona: string; personaDescription: string; actorId: string; goal: string }>;
  facilitatorGoal: string;
  villageStance: "stay_quiet" | "step_in" | "close_loop";
  conversationHistory: string;
  villageResponse: string | null;
  turnIndex: number;
  maxTurns: number;
}): Promise<GroupCoordinatorReply> {
  const allowed = opts.speakers.map((s) => s.actorId);
  const fallbackId = allowed[0] ?? "";
  const speakerBlock = opts.speakers
    .map(
      (s) =>
        `- ${s.persona} (actorId=${s.actorId}): ${s.personaDescription}\n  Their goal: ${s.goal}`,
    )
    .join("\n");

  const stanceNote =
    opts.villageStance === "stay_quiet"
      ? "Humans are talking to each other. They should not @ Village unless the scene would naturally end."
      : opts.villageStance === "close_loop"
        ? "The job is finishing. If Village drafted a receipt or invoice and asked \"Send it?\", have the provider say \"yes send it\". Do not mark sceneComplete until Village actually sent, cancelled, or moved something. Asking to confirm is not done."
        : "The thread has something unsigned (time, new work, a fight about the slot). Someone should pull Village in if the humans cannot settle it.";

  const prompt = `# Speakers
${speakerBlock}

# Scene goal
${opts.facilitatorGoal}

# Village stance for this scene
${opts.villageStance}
${stanceNote}

# Conversation so far
${opts.conversationHistory}

# Village just now
${opts.villageResponse?.trim() ? `"${opts.villageResponse}"` : "(Village said nothing)"}

Turn ${opts.turnIndex + 1} of ${opts.maxTurns}.

Return JSON with actorId, nextMessage, sceneComplete, gaveUp.`;

  try {
    const result = await callClaude({
      model: CLAUDE_MAIN_AGENT,
      system: COORDINATOR_SYSTEM,
      messages: [{ role: "user", content: prompt }],
      ctx: opts.ctx,
      purpose: "classifier",
      maxTokens: 256,
    });

    const parsed = parseGroupCoordinatorReply(result.content ?? "{}", allowed);
    if (parsed) return parsed;
  } catch {
    // Fall through to a deterministic closer so the scene ends.
  }

  return {
    actorId: fallbackId,
    nextMessage: "",
    sceneComplete: true,
    gaveUp: opts.turnIndex + 1 >= opts.maxTurns,
  };
}
