/** True when the eval runner is exercising the pipeline in-process. */
export function isEvalMode(): boolean {
  return process.env.EVAL_MODE === "1";
}

/**
 * QA booking slice opted into a real AgentMail send. SMS and other live
 * services stay stubbed under EVAL_MODE.
 */
export function isQaLiveAgentMail(): boolean {
  return process.env.QA_AGENTMAIL_LIVE === "1";
}
