import { describe, expect, it } from "vitest";

import { buildProviderToolPrefs } from "@/lib/settings/tool-policy";
import { composeTools } from "@/lib/tools/compose";
import {
  lockStandingPlan,
  lockStandingPlanWithAutopay,
} from "@/lib/tools/provider/lock-standing-plan";

// Vinny offers autopay only where Village has it on for this owner
// (rollout flag and a Lite or Pro plan).
describe("autopay gate in the provider registry", () => {
  const find = (tools: ReturnType<typeof composeTools>, name: string) =>
    tools.find((t) => t.name === name);

  it("off: no get_autopay_status and lock_standing_plan has no card-link option", () => {
    for (const prefs of [buildProviderToolPrefs(null, null, {}), null]) {
      const tools = composeTools("provider_dm", prefs, "provider");
      expect(find(tools, "get_autopay_status")).toBeUndefined();
      expect(find(tools, "lock_standing_plan")).toBe(lockStandingPlan);
    }
  });

  it("on: the read tool and the card-link option are there", () => {
    const tools = composeTools(
      "provider_dm",
      buildProviderToolPrefs(null, null, { autopay: true }),
      "provider",
    );
    expect(find(tools, "get_autopay_status")).toBeDefined();
    expect(find(tools, "lock_standing_plan")).toBe(lockStandingPlanWithAutopay);
  });

  it("a stale tool policy can't turn the gate on", () => {
    const prefs = buildProviderToolPrefs({ disabled: [] }, null, { autopay: false });
    expect(prefs.disabledToolNames.has("get_autopay_status")).toBe(true);
  });
});
