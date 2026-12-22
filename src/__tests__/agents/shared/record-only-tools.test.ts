import { describe, expect, it } from "vitest";

import {
  isRecordOnlyToolName,
  recordResultIsFinal,
} from "@/agents/shared/record-only-tools";
import { isWriteToolName } from "@/agents/shared/write-tools";

describe("record-only tools", () => {
  it("lists only tools whose result never shows up in a reply", () => {
    for (const name of ["record_signup_details", "record_task_fact", "record_identity"]) {
      expect(isRecordOnlyToolName(name)).toBe(true);
    }
    for (const name of ["send_signup_link", "draft_sample_quote", "check_scheduling_availability"]) {
      expect(isRecordOnlyToolName(name)).toBe(false);
    }
  });

  it("never overlaps the hard-write list", () => {
    for (const name of ["record_signup_details", "record_task_fact", "record_identity"]) {
      expect(isWriteToolName(name)).toBe(false);
    }
  });

  it("treats a failed save or a named next step as not final", () => {
    expect(recordResultIsFinal("OK: Saved.")).toBe(true);
    expect(recordResultIsFinal("identity updated")).toBe(true);
    expect(recordResultIsFinal("FAILED: signup draft not found")).toBe(false);
    expect(recordResultIsFinal("Error: invalid input")).toBe(false);
    expect(recordResultIsFinal("OK: Saved. Next step: call send_signup_link.")).toBe(false);
  });
});
