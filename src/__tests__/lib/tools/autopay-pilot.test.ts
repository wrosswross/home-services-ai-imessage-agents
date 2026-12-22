import { afterEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  env: {
    AUTOPAY_ENABLED: undefined as string | undefined,
    AUTOPAY_PROVIDER_PROFILE_IDS: undefined as string | undefined,
  },
}));
vi.mock("@/lib/env", () => ({ env: m.env }));
vi.mock("@/lib/prisma", () => ({
  prisma: { $queryRaw: async () => [{ tier: "SCALE", plan_source: "stripe" }] },
}));

import { providerHasAutopay } from "@/lib/provider/autopay-plan";
import {
  autopayToolsEnabled,
  buildProviderToolPrefs,
} from "@/lib/settings/tool-policy";
import { composeTools } from "@/lib/tools/compose";
import {
  lockStandingPlan,
  lockStandingPlanWithAutopay,
} from "@/lib/tools/provider/lock-standing-plan";

// Pilot: the per-tenant list drives Vinny's prompt lines (via
// autopayToolsEnabled), get_autopay_status and lock_standing_plan's card link.
const PILOT = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";

async function vinnyFor(tenantId: string) {
  const prefs = buildProviderToolPrefs(null, null, {
    autopay: await providerHasAutopay(tenantId),
  });
  const tools = composeTools("provider_dm", prefs, "provider");
  return {
    promptLines: autopayToolsEnabled(prefs),
    status: tools.find((t) => t.name === "get_autopay_status"),
    lock: tools.find((t) => t.name === "lock_standing_plan"),
  };
}

afterEach(() => {
  m.env.AUTOPAY_ENABLED = undefined;
  m.env.AUTOPAY_PROVIDER_PROFILE_IDS = undefined;
});

describe("autopay pilot list in Vinny's registry", () => {
  it("a listed tenant gets the autopay lines, the read tool and the card link", async () => {
    m.env.AUTOPAY_PROVIDER_PROFILE_IDS = PILOT;
    const vinny = await vinnyFor(PILOT);
    expect(vinny.promptLines).toBe(true);
    expect(vinny.status).toBeDefined();
    expect(vinny.lock).toBe(lockStandingPlanWithAutopay);
  });

  it("a tenant off the list gets exactly today's registry", async () => {
    m.env.AUTOPAY_PROVIDER_PROFILE_IDS = PILOT;
    const listedOther = await vinnyFor(OTHER);
    m.env.AUTOPAY_PROVIDER_PROFILE_IDS = undefined;
    const today = await vinnyFor(OTHER);
    for (const vinny of [listedOther, today]) {
      expect(vinny.promptLines).toBe(false);
      expect(vinny.status).toBeUndefined();
      expect(vinny.lock).toBe(lockStandingPlan);
    }
  });
});
