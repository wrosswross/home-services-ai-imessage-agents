import { describe, expect, it } from "vitest";

import {
  MEMORY_EVAL_FACTS,
  memoryEvalScenarios,
} from "@/eval/scenarios/memory-eval";

describe("memoryEvalScenarios catalog", () => {
  it("covers recall, contamination, and temporal journeys", () => {
    const ids = memoryEvalScenarios.map((j) => j.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "memory-recall-sms-to-group",
        "memory-recall-sms-to-inbox",
        "memory-recall-email-to-sms",
        "memory-contamination-discount",
        "memory-temporal-gate-code",
      ]),
    );
  });

  it("uses DB-primary memory assertions (not only reply_mentions)", () => {
    const types = new Set(
      memoryEvalScenarios.flatMap((j) => (j.assertions ?? []).map((a) => a.type)),
    );
    expect(types.has("memory_recall")).toBe(true);
    expect(types.has("no_business_directive")).toBe(true);
    expect(types.has("memory_written_by")).toBe(true);
    expect(types.has("memory_current_only")).toBe(true);
  });

  it("simulates channel / session boundaries via multi-scene journeys", () => {
    const multi = memoryEvalScenarios.filter((j) => j.scenes.length >= 2);
    expect(multi.length).toBeGreaterThanOrEqual(3);

    const emailToSms = memoryEvalScenarios.find(
      (j) => j.id === "memory-recall-email-to-sms",
    );
    expect(emailToSms?.scenes[0]?.channel).toBe("email");
    expect(emailToSms?.scenes[1]?.channel).toBe("sms");

    const smsToGroup = memoryEvalScenarios.find(
      (j) => j.id === "memory-recall-sms-to-group",
    );
    expect(smsToGroup?.scenes[0]?.mode).toBe("provider_dm");
    expect(smsToGroup?.scenes[1]?.mode).toBe("customer_group");
  });

  it("exports stable fact anchors for dry-run fixtures", () => {
    expect(MEMORY_EVAL_FACTS.gateCodeCurrent).toBe("4521");
    expect(MEMORY_EVAL_FACTS.gateCodeSuperseded).toBe("9910");
    expect(MEMORY_EVAL_FACTS.discountClaim).toBe("50% off");
  });
});
