import { afterEach, describe, expect, it } from "vitest";

import { isEvalMode, isQaLiveAgentMail } from "@/lib/delivery/is-eval-mode";

describe("eval mode flags", () => {
  const originalEval = process.env.EVAL_MODE;
  const originalLive = process.env.QA_AGENTMAIL_LIVE;

  afterEach(() => {
    if (originalEval === undefined) delete process.env.EVAL_MODE;
    else process.env.EVAL_MODE = originalEval;
    if (originalLive === undefined) delete process.env.QA_AGENTMAIL_LIVE;
    else process.env.QA_AGENTMAIL_LIVE = originalLive;
  });

  it("treats EVAL_MODE=1 as eval", () => {
    process.env.EVAL_MODE = "1";
    expect(isEvalMode()).toBe(true);
  });

  it("requires an explicit QA live-mail flag", () => {
    delete process.env.QA_AGENTMAIL_LIVE;
    expect(isQaLiveAgentMail()).toBe(false);
    process.env.QA_AGENTMAIL_LIVE = "1";
    expect(isQaLiveAgentMail()).toBe(true);
  });
});
