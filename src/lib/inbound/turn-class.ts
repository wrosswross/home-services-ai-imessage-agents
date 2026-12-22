import { isWriteToolName } from "@/agents/shared/write-tools";

export type InboundTurnClass = "script" | "fast_talk" | "write";

/**
 * Modes whose whole turn, through the first reply bubble, runs as the one
 * `inbound-turn` step (resolve, persist, script or agent, send).
 */
export function usesHotInboundTurn(mode: string): boolean {
  return mode === "homeowner_dm" || mode === "provider_dm" || mode === "customer_group";
}

export function isFastTalkMode(mode: string): boolean {
  return (
    mode === "customer_group" ||
    mode === "crew_dm" ||
    mode === "team_group" ||
    mode === "homeowner_dm" ||
    mode === "provider_dm"
  );
}

export function inboundTurnClass(mode: string, script: boolean): InboundTurnClass {
  if (script) return "script";
  if (isFastTalkMode(mode)) return "fast_talk";
  return "write";
}

/** After tools: a hard write inside a talk envelope is still a write turn. */
export function inboundTurnClassAfterTools(
  mode: string,
  script: boolean,
  toolNames: readonly string[],
): InboundTurnClass {
  if (script) return "script";
  if (toolNames.some((name) => isWriteToolName(name))) return "write";
  return inboundTurnClass(mode, false);
}
