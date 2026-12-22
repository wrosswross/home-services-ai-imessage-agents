// @vitest-environment node
import { describe, expect, it } from "vitest";

import { autopayPlanName } from "@/records/lib/autopay/plan-name";

const name = (title: string | null, service: string | null = null) =>
  autopayPlanName({ title, providerService: service ? { name: service } : null });

// Every autopay text puts "plan" after the name ("your {plan} plan?").
describe("autopayPlanName", () => {
  it("keeps the owner's title", () => {
    expect(name("Weekly mowing")).toBe("Weekly mowing");
    expect(name("  Lawn program ", "Mowing")).toBe("Lawn program");
  });

  it("drops a trailing plan so the text never reads plan plan", () => {
    expect(name("Weekly mowing plan")).toBe("Weekly mowing");
    expect(name("Gold Service Plan")).toBe("Gold");
    expect(name("Planting")).toBe("Planting");
    expect(name("Pool plans")).toBe("Pool plans");
  });

  it("falls back to the service, then recurring, when nothing is left", () => {
    expect(name("Plan", "Mowing")).toBe("Mowing");
    expect(name("Service plan", null)).toBe("recurring");
    expect(name(null, "Mowing plan")).toBe("Mowing");
    expect(name(null, null)).toBe("recurring");
  });
});
