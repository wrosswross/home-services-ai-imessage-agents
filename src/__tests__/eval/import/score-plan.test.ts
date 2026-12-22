import { describe, it, expect } from "vitest";

import { clonePlan, fixturePlan, SPREADSHEET_FIXTURES } from "@/__tests__/lib/import/import-test-utils";
import { passesBar, scorePlan, type PlanAnswerKey } from "@/eval/import/score-plan";

describe("scorePlan", () => {
  it.each(SPREADSHEET_FIXTURES)("%s: the recorded plan scores 100% against the answer key", (name) => {
    const { fixture, plan } = fixturePlan(name);
    const score = scorePlan(plan, fixture.expected.plan as PlanAnswerKey);
    expect(score.columnsRight).toBe(score.columns);
    expect(score.entitiesRight).toBe(score.sheets);
    expect(score.joinsFound).toBe(score.joinsExpected);
    expect(score.wrongCritical).toEqual([]);
    expect(passesBar([score])).toBe(true);
  });

  it("counts a wrong money column as critical and fails the bar", () => {
    const { fixture, plan } = fixturePlan("day-first-csv");
    const bad = clonePlan(plan);
    bad.sheets[0]!.columns.find((c) => c.column === "Postcode")!.field = "amount";
    const score = scorePlan(bad, fixture.expected.plan as PlanAnswerKey);
    expect(score.wrongCritical).toEqual([expect.objectContaining({ column: "Postcode", got: "amount" })]);
    expect(passesBar([score])).toBe(false);
  });
});
