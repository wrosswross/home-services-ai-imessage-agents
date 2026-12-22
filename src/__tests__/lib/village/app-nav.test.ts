import { describe, expect, it } from "vitest";

import { buildProviderCapabilityPromptSection } from "@/agents/provider/build-provider-capability-prompt";
import {
  APP_NAV_PATHS,
  appNavPath,
  buildAppNavPromptBlock,
} from "@/lib/village/app-nav";

// Paths Vinny gave that do not exist in the Village app, and
// older prompt wording that pointed at screens or labels that are not there.
const INVENTED = [
  /Profile\s*>\s*Embed/i,
  /Get Work\s*>\s*Forms/i,
  /Get work,\s*Forms/i,
  /Get work \(Forms\)/i,
  /Settings\s*>\s*Messaging/i,
  /tap Inbox/i,
  /Jobs page/i,
];

describe("Village app nav paths", () => {
  it("puts the instant quote form under Booking page > Distribution > Embed", () => {
    expect(appNavPath("instantQuoteForm")).toBe("Booking page > Distribution > Embed");
  });

  it("keeps the other paths as the app labels them", () => {
    expect(appNavPath("leadForms")).toBe("Get work");
    expect(appNavPath("customerMessaging")).toBe("Settings > Customer communications");
    expect(appNavPath("crewPayroll")).toBe("Crew > Payroll");
    expect(appNavPath("bookingPageReferral")).toBe("Booking page > Referral offer");
    expect(appNavPath("bookingPageHeader")).toBe("Booking page > Profile picture, header & intro");
    expect(appNavPath("bookingPageServices")).toBe("Booking page > Services & pricing");
    expect(appNavPath("bookingPagePortfolio")).toBe("Booking page > Portfolio");
  });

  it("builds the prompt block from the paths, with no invented ones", () => {
    const block = buildAppNavPromptBlock();
    for (const key of Object.keys(APP_NAV_PATHS) as (keyof typeof APP_NAV_PATHS)[]) {
      if (key === "crewSchedule") continue;
      expect(block).toContain(appNavPath(key));
    }
    expect(block).toContain("Never make up a menu path");
    for (const bad of INVENTED) expect(block).not.toMatch(bad);
    expect(block).not.toMatch(/[—–]/);
  });

  it("is in the provider capability prompt, which no longer sends instant quotes to Get work", () => {
    const prompt = buildProviderCapabilityPromptSection();
    expect(prompt).toContain("## Finding things in the Village app");
    expect(prompt).toContain(
      "The instant quote form is a different thing and lives at Booking page > Distribution > Embed",
    );
    for (const bad of INVENTED) expect(prompt).not.toMatch(bad);
  });
});
