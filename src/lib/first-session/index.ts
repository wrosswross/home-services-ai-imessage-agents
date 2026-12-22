export type { FirstSessionChannel, FirstSessionAppChip } from "@/lib/first-session/copy";
export {
  FIRST_SESSION_APP_CHIPS,
  FIRST_SESSION_APP_EMPTY_LINE,
  FIRST_SESSION_FORK_QUESTION,
  FIRST_SESSION_HOMEOWNER_ACK,
  FIRST_SESSION_NEED_WORK_SEED,
  FIRST_SESSION_OPTION_HOME_SERVICE,
  FIRST_SESSION_OPTION_NEED_WORK,
  FIRST_SESSION_POLL_TITLE,
  FIRST_SESSION_PROVIDER_PITCH_CTA,
  FIRST_SESSION_PROVIDER_PITCH_CTA_SMS,
  FIRST_SESSION_PROVIDER_PITCH_INTRO,
  FIRST_SESSION_SIGNUP_SCRIPT,
  firstSessionEmptyLine,
  formatFirstSessionForkBubbles,
  formatFirstSessionForkOptions,
  formatFirstSessionForkSms,
} from "@/lib/first-session/copy";
export type { FirstSessionRole, ParseFirstSessionReply } from "@/lib/first-session/parse";
export { parseFirstSessionReply } from "@/lib/first-session/parse";
export type {
  ColdProviderPitchState,
  FirstSessionFactState,
} from "@/lib/first-session/state";
export {
  FIRST_SESSION_FACT_KEY,
  FIRST_SESSION_PITCH_FACT_KEY,
  findColdProviderPitchByMessageId,
  getColdProviderPitch,
  writeColdProviderPitch,
  FIRST_SESSION_POLL_FACT_KEY,
  getFirstSessionState,
  writeFirstSessionPollId,
  writeFirstSessionState,
} from "@/lib/first-session/state";
export type {
  FirstSessionHandleInput,
  FirstSessionScriptResult,
} from "@/lib/first-session/handle";
export {
  handleFirstSessionInbound,
  isFirstSessionCandidate,
} from "@/lib/first-session/handle";
