import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FEATURE_FLAGS, isFeatureFlagEnabled, isNeedsYouFocusEnabled } from "@/records/lib/flags/flags";
import type { FeatureFlagKey } from "@/records/lib/flags/flags";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isFeatureFlagEnabled", () => {
  it("defaults on when the env var is unset or empty", () => {
    vi.stubEnv("NEXT_PUBLIC_FLAG_IA_SHELL", undefined);
    expect(isFeatureFlagEnabled("ia-shell")).toBe(true);

    vi.stubEnv("NEXT_PUBLIC_FLAG_IA_SHELL", "");
    expect(isFeatureFlagEnabled("ia-shell")).toBe(true);
  });

  it('enables for "true" and "1"', () => {
    vi.stubEnv("NEXT_PUBLIC_FLAG_IA_SHELL", "true");
    expect(isFeatureFlagEnabled("ia-shell")).toBe(true);

    vi.stubEnv("NEXT_PUBLIC_FLAG_IA_SHELL", "1");
    expect(isFeatureFlagEnabled("ia-shell")).toBe(true);
  });

  it("enables after trim and lowercase", () => {
    vi.stubEnv("NEXT_PUBLIC_FLAG_IA_SHELL", "TRUE");
    expect(isFeatureFlagEnabled("ia-shell")).toBe(true);

    vi.stubEnv("NEXT_PUBLIC_FLAG_IA_SHELL", " true ");
    expect(isFeatureFlagEnabled("ia-shell")).toBe(true);
  });

  it("rolls back to the legacy nav only for explicit false/0", () => {
    vi.stubEnv("NEXT_PUBLIC_FLAG_IA_SHELL", "false");
    expect(isFeatureFlagEnabled("ia-shell")).toBe(false);

    vi.stubEnv("NEXT_PUBLIC_FLAG_IA_SHELL", "0");
    expect(isFeatureFlagEnabled("ia-shell")).toBe(false);

    vi.stubEnv("NEXT_PUBLIC_FLAG_IA_SHELL", " FALSE ");
    expect(isFeatureFlagEnabled("ia-shell")).toBe(false);
  });

  it("treats garbage as on so a typo cannot hide the new shell", () => {
    for (const value of ["yes", "garbage", "enabled"]) {
      vi.stubEnv("NEXT_PUBLIC_FLAG_IA_SHELL", value);
      expect(isFeatureFlagEnabled("ia-shell")).toBe(true);
    }
  });

  it("keeps Vinny off unless explicitly enabled", () => {
    for (const value of [undefined, "", "false", "0", "garbage"]) {
      vi.stubEnv("NEXT_PUBLIC_FLAG_VINNY_CELEBRATIONS", value);
      expect(isFeatureFlagEnabled("vinny-celebrations")).toBe(false);
    }

    for (const value of ["true", "1", " TRUE "]) {
      vi.stubEnv("NEXT_PUBLIC_FLAG_VINNY_CELEBRATIONS", value);
      expect(isFeatureFlagEnabled("vinny-celebrations")).toBe(true);
    }
  });

  it("keeps simplified-comms-ia off unless explicitly enabled", () => {
    for (const value of [undefined, "", "false", "0", "garbage", "yes", "enabled"]) {
      vi.stubEnv("NEXT_PUBLIC_FLAG_SIMPLIFIED_COMMS_IA", value);
      expect(isFeatureFlagEnabled("simplified-comms-ia")).toBe(false);
    }

    for (const value of ["true", "1", " TRUE ", " 1 "]) {
      vi.stubEnv("NEXT_PUBLIC_FLAG_SIMPLIFIED_COMMS_IA", value);
      expect(isFeatureFlagEnabled("simplified-comms-ia")).toBe(true);
    }
  });

  it("does not change ia-shell opt-out behavior when simplified-comms-ia is set", () => {
    vi.stubEnv("NEXT_PUBLIC_FLAG_SIMPLIFIED_COMMS_IA", "true");
    vi.stubEnv("NEXT_PUBLIC_FLAG_IA_SHELL", undefined);
    expect(isFeatureFlagEnabled("ia-shell")).toBe(true);

    vi.stubEnv("NEXT_PUBLIC_FLAG_IA_SHELL", "false");
    expect(isFeatureFlagEnabled("ia-shell")).toBe(false);
    expect(isFeatureFlagEnabled("simplified-comms-ia")).toBe(true);
  });

  it("keeps simplified-provider-forms off unless explicitly enabled", () => {
    for (const value of [undefined, "", "false", "0", "garbage", "yes", "enabled"]) {
      vi.stubEnv("NEXT_PUBLIC_FLAG_SIMPLIFIED_PROVIDER_FORMS", value);
      expect(isFeatureFlagEnabled("simplified-provider-forms")).toBe(false);
    }

    for (const value of ["true", "1", " TRUE ", " 1 "]) {
      vi.stubEnv("NEXT_PUBLIC_FLAG_SIMPLIFIED_PROVIDER_FORMS", value);
      expect(isFeatureFlagEnabled("simplified-provider-forms")).toBe(true);
    }
  });

  it("does not change comms-ia or ia-shell when simplified-provider-forms is set", () => {
    vi.stubEnv("NEXT_PUBLIC_FLAG_SIMPLIFIED_PROVIDER_FORMS", "true");
    vi.stubEnv("NEXT_PUBLIC_FLAG_SIMPLIFIED_COMMS_IA", undefined);
    vi.stubEnv("NEXT_PUBLIC_FLAG_IA_SHELL", undefined);
    expect(isFeatureFlagEnabled("simplified-provider-forms")).toBe(true);
    expect(isFeatureFlagEnabled("simplified-comms-ia")).toBe(false);
    expect(isFeatureFlagEnabled("ia-shell")).toBe(true);

    vi.stubEnv("NEXT_PUBLIC_FLAG_SIMPLIFIED_COMMS_IA", "true");
    vi.stubEnv("NEXT_PUBLIC_FLAG_IA_SHELL", "false");
    expect(isFeatureFlagEnabled("simplified-comms-ia")).toBe(true);
    expect(isFeatureFlagEnabled("ia-shell")).toBe(false);
    expect(isFeatureFlagEnabled("simplified-provider-forms")).toBe(true);
  });

  it("keeps needs-you-focus off unless explicitly enabled", () => {
    for (const value of [undefined, "", "false", "0", "garbage", "yes", "enabled"]) {
      vi.stubEnv("NEXT_PUBLIC_FLAG_NEEDS_YOU_FOCUS", value);
      expect(isFeatureFlagEnabled("needs-you-focus")).toBe(false);
    }

    for (const value of ["true", "1", " TRUE ", " 1 "]) {
      vi.stubEnv("NEXT_PUBLIC_FLAG_NEEDS_YOU_FOCUS", value);
      expect(isFeatureFlagEnabled("needs-you-focus")).toBe(true);
    }
  });

  it("keeps settings-redesign off unless explicitly enabled", () => {
    for (const value of [undefined, "", "false", "0", "garbage", "yes", "enabled"]) {
      vi.stubEnv("NEXT_PUBLIC_FLAG_SETTINGS_REDESIGN", value);
      expect(isFeatureFlagEnabled("settings-redesign")).toBe(false);
    }

    for (const value of ["true", "1", " TRUE ", " 1 "]) {
      vi.stubEnv("NEXT_PUBLIC_FLAG_SETTINGS_REDESIGN", value);
      expect(isFeatureFlagEnabled("settings-redesign")).toBe(true);
    }
  });
});

describe("isNeedsYouFocusEnabled", () => {
  it("stays off unless both needs-you-focus and simplified-comms-ia are on", () => {
    vi.stubEnv("NEXT_PUBLIC_FLAG_NEEDS_YOU_FOCUS", undefined);
    vi.stubEnv("NEXT_PUBLIC_FLAG_SIMPLIFIED_COMMS_IA", undefined);
    expect(isNeedsYouFocusEnabled()).toBe(false);

    vi.stubEnv("NEXT_PUBLIC_FLAG_NEEDS_YOU_FOCUS", "true");
    vi.stubEnv("NEXT_PUBLIC_FLAG_SIMPLIFIED_COMMS_IA", undefined);
    expect(isNeedsYouFocusEnabled()).toBe(false);

    vi.stubEnv("NEXT_PUBLIC_FLAG_NEEDS_YOU_FOCUS", undefined);
    vi.stubEnv("NEXT_PUBLIC_FLAG_SIMPLIFIED_COMMS_IA", "true");
    expect(isNeedsYouFocusEnabled()).toBe(false);

    vi.stubEnv("NEXT_PUBLIC_FLAG_NEEDS_YOU_FOCUS", "true");
    vi.stubEnv("NEXT_PUBLIC_FLAG_SIMPLIFIED_COMMS_IA", "true");
    expect(isNeedsYouFocusEnabled()).toBe(true);

    vi.stubEnv("NEXT_PUBLIC_FLAG_NEEDS_YOU_FOCUS", "1");
    vi.stubEnv("NEXT_PUBLIC_FLAG_SIMPLIFIED_COMMS_IA", "1");
    expect(isNeedsYouFocusEnabled()).toBe(true);
  });
});

describe("FEATURE_FLAGS registry", () => {
  it("every removeBy parses as a valid YYYY-MM-DD date", () => {
    for (const flag of Object.values(FEATURE_FLAGS)) {
      expect(flag.removeBy).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const parsed = new Date(`${flag.removeBy}T00:00:00.000Z`);
      expect(Number.isNaN(parsed.getTime())).toBe(false);
      // Round-trip: Date must represent the same calendar day.
      expect(parsed.toISOString().slice(0, 10)).toBe(flag.removeBy);
    }
  });

  /**
   * Intentional failure when a flag outlives its removal date.
   * Resolve by deleting the flag plus its legacy branch, or (if the rollout
   * genuinely slipped) move `removeBy` deliberately in the same commit.
   */
  it("every removeBy is still in the future", () => {
    const todayKey = new Date().toISOString().slice(0, 10);

    for (const [key, flag] of Object.entries(FEATURE_FLAGS) as [
      FeatureFlagKey,
      (typeof FEATURE_FLAGS)[FeatureFlagKey],
    ][]) {
      expect(
        flag.removeBy > todayKey,
        `Feature flag "${key}" (${flag.envVar}) has passed removeBy=${flag.removeBy}. ` +
          `Delete the flag and its legacy nav, or if the rollout genuinely slipped, ` +
          `move the date deliberately in the same commit.`,
      ).toBe(true);
    }
  });

  /**
   * Encodes the flags-vs-entitlements boundary: rollout flags must never
   * import paid-plan helpers from `src/lib/tier/`. Comments may mention the
   * path; this asserts there is no actual import.
   */
  it("does not import from src/lib/tier", () => {
    const source = readFileSync(resolve(process.cwd(), "src/records/lib/flags/flags.ts"), "utf8");
    expect(source).not.toMatch(/import\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["'][^"']*lib\/tier/);
  });

  it("registers simplified-comms-ia as an opt-in public env flag", () => {
    const flag = FEATURE_FLAGS["simplified-comms-ia"];
    expect(flag.key).toBe("simplified-comms-ia");
    expect(flag.envVar).toBe("NEXT_PUBLIC_FLAG_SIMPLIFIED_COMMS_IA");
    const source = readFileSync(resolve(process.cwd(), "src/records/lib/flags/flags.ts"), "utf8");
    expect(source).toMatch(
      /"simplified-comms-ia":\s*\(\)\s*=>\s*parseOptInEnv\(process\.env\.NEXT_PUBLIC_FLAG_SIMPLIFIED_COMMS_IA\)/,
    );
    expect(source).toMatch(/process\.env\.NEXT_PUBLIC_FLAG_SIMPLIFIED_COMMS_IA/);
  });

  it("registers simplified-provider-forms as an opt-in public env flag", () => {
    const flag = FEATURE_FLAGS["simplified-provider-forms"];
    expect(flag.key).toBe("simplified-provider-forms");
    expect(flag.envVar).toBe("NEXT_PUBLIC_FLAG_SIMPLIFIED_PROVIDER_FORMS");
    expect(flag.removeBy).toBe("2027-03-01");
    expect(flag.removeBy <= "2027-03-01").toBe(true);
    const source = readFileSync(resolve(process.cwd(), "src/records/lib/flags/flags.ts"), "utf8");
    expect(source).toMatch(
      /"simplified-provider-forms":\s*\(\)\s*=>\s*parseOptInEnv\(process\.env\.NEXT_PUBLIC_FLAG_SIMPLIFIED_PROVIDER_FORMS\)/,
    );
    expect(source).toMatch(/process\.env\.NEXT_PUBLIC_FLAG_SIMPLIFIED_PROVIDER_FORMS/);
    expect(source).not.toMatch(
      /"simplified-provider-forms":\s*\(\)\s*=>\s*parseOptInEnv\(process\.env\[/,
    );
  });

  it("registers needs-you-focus as an opt-in public env flag", () => {
    const flag = FEATURE_FLAGS["needs-you-focus"];
    expect(flag.key).toBe("needs-you-focus");
    expect(flag.envVar).toBe("NEXT_PUBLIC_FLAG_NEEDS_YOU_FOCUS");
    expect(flag.removeBy).toBe("2027-06-01");
    const source = readFileSync(resolve(process.cwd(), "src/records/lib/flags/flags.ts"), "utf8");
    expect(source).toMatch(
      /"needs-you-focus":\s*\(\)\s*=>\s*parseOptInEnv\(process\.env\.NEXT_PUBLIC_FLAG_NEEDS_YOU_FOCUS\)/,
    );
    expect(source).toMatch(/process\.env\.NEXT_PUBLIC_FLAG_NEEDS_YOU_FOCUS/);
    expect(source).not.toMatch(/"needs-you-focus":\s*\(\)\s*=>\s*parseOptInEnv\(process\.env\[/);
  });

  it("registers settings-redesign as an opt-in public env flag", () => {
    const flag = FEATURE_FLAGS["settings-redesign"];
    expect(flag.key).toBe("settings-redesign");
    expect(flag.envVar).toBe("NEXT_PUBLIC_FLAG_SETTINGS_REDESIGN");
    expect(flag.removeBy).toBe("2027-04-01");
    const source = readFileSync(resolve(process.cwd(), "src/records/lib/flags/flags.ts"), "utf8");
    expect(source).toMatch(
      /"settings-redesign":\s*\(\)\s*=>\s*parseOptInEnv\(process\.env\.NEXT_PUBLIC_FLAG_SETTINGS_REDESIGN\)/,
    );
    expect(source).toMatch(/process\.env\.NEXT_PUBLIC_FLAG_SETTINGS_REDESIGN/);
    expect(source).not.toMatch(/"settings-redesign":\s*\(\)\s*=>\s*parseOptInEnv\(process\.env\[/);
  });

  it("keeps autopay off unless explicitly enabled", () => {
    for (const value of [undefined, "", "false", "0", "garbage"]) {
      vi.stubEnv("NEXT_PUBLIC_FLAG_AUTOPAY", value);
      expect(isFeatureFlagEnabled("autopay")).toBe(false);
    }
    for (const value of ["true", "1", " TRUE "]) {
      vi.stubEnv("NEXT_PUBLIC_FLAG_AUTOPAY", value);
      expect(isFeatureFlagEnabled("autopay")).toBe(true);
    }
  });

  it("registers autopay as an opt-in public env flag", () => {
    const flag = FEATURE_FLAGS.autopay;
    expect(flag.envVar).toBe("NEXT_PUBLIC_FLAG_AUTOPAY");
    const source = readFileSync(resolve(process.cwd(), "src/records/lib/flags/flags.ts"), "utf8");
    expect(source).toMatch(
      /autopay:\s*\(\)\s*=>\s*parseOptInEnv\(process\.env\.NEXT_PUBLIC_FLAG_AUTOPAY\)/,
    );
  });
});
