import { describe, expect, it } from "vitest";

import { HOMEOWNER_STATIC_PROMPT } from "@/agents/homeowner/system-prompt";
import {
  STATIC_PROMPT,
  buildProviderStaticPrompt,
} from "@/agents/provider/system-prompt";
import { lockStandingPlanWithAutopay } from "@/lib/tools/provider/lock-standing-plan";
import { buildPreferencesView } from "@/lib/provider/apply-preferences-patch";
import { buildProviderToolPrefs } from "@/lib/settings/tool-policy";

function promptWithAutopay(autopay: boolean): string {
  const prefs = buildProviderToolPrefs(null, null, { autopay });
  return buildProviderStaticPrompt({
    view: buildPreferencesView({
      preferredLanguage: null,
      proactiveEnabled: false,
      quietHoursStart: null,
      quietHoursEnd: null,
      quietHoursTimezone: null,
      toolPolicy: null,
      channelPolicy: null,
    }),
    channelPolicy: null,
    disabledToolNames: prefs.disabledToolNames,
  });
}

// Cards are saved only through Stripe Checkout from Village's
// card link. Vinny never asks for, repeats or accepts a card number in chat.
describe("card numbers stay out of chat", () => {
  it("the provider prompt refuses card numbers whether or not autopay is live", () => {
    expect(STATIC_PROMPT).toContain(
      "Never ask for, repeat or accept a card number in chat",
    );
    expect(promptWithAutopay(false)).toContain(
      "Never ask for, repeat or accept a card number in chat",
    );
  });

  it("autopay lines appear only where autopay is live for the owner", () => {
    for (const prompt of [STATIC_PROMPT, promptWithAutopay(false)]) {
      expect(prompt).not.toContain("autopayRequested");
      expect(prompt).not.toContain("get_autopay_status");
    }
    const live = promptWithAutopay(true);
    expect(live).toContain("autopayRequested: true");
    expect(live).toContain("Cards are only saved from that link");
    expect(live).toContain("get_autopay_status");
  });

  it("the homeowner prompt refuses card numbers", () => {
    expect(HOMEOWNER_STATIC_PROMPT).toContain(
      "Never ask for, repeat or accept a card number in a text",
    );
  });

  it("no prompt asks for card digits", () => {
    for (const prompt of [STATIC_PROMPT, HOMEOWNER_STATIC_PROMPT]) {
      expect(prompt).not.toMatch(
        /(?:send|text|give|share|read)(?: me| us)? (?:your |the |their )?(?:card number|card details|credit card|CVV|CVC)/i,
      );
    }
  });

  it("the lock_standing_plan tool has no card number field", () => {
    const shape = (
      lockStandingPlanWithAutopay as unknown as {
        parameters: { shape: Record<string, unknown> };
      }
    ).parameters.shape;
    expect(Object.keys(shape)).toContain("autopayRequested");
    for (const key of Object.keys(shape)) {
      expect(key).not.toMatch(/card(number|num|digits)|cvv|cvc|pan\b|expiry/i);
    }
  });
});
