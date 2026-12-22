import { describe, it, expect } from "vitest";

import {
  buildProviderToolPrefs,
  isAgentCapabilityEnabled,
  isEmailCapabilityEnabled,
  mergeAgentCapabilityToggle,
} from "@/lib/settings/tool-policy";

describe("tool-policy", () => {
  it("defaults all agent capabilities to enabled", () => {
    expect(isAgentCapabilityEnabled("quotes", {})).toBe(true);
    const prefs = buildProviderToolPrefs({}, {});
    expect(prefs.disabledToolNames.has("draft_quote")).toBe(false);
  });

  it("disables tools when agent capability is off", () => {
    const toolPolicy = mergeAgentCapabilityToggle({}, "quotes", false);
    const prefs = buildProviderToolPrefs(toolPolicy, {});
    expect(prefs.disabledToolNames.has("draft_quote")).toBe(true);
    expect(prefs.disabledToolNames.has("set_quote_scheduling")).toBe(true);
    expect(prefs.disabledToolNames.has("lookup_customer")).toBe(false);
  });

  it("gates send_review_request when email review capability is off", () => {
    const prefs = buildProviderToolPrefs(
      {},
      { reviews: { enabled: false } },
    );
    expect(prefs.disabledToolNames.has("send_review_request")).toBe(true);
  });

  it("keeps send_review_request when nothing is stored (default on) on a review plan", () => {
    const prefs = buildProviderToolPrefs({}, {}, { reviewRequests: true });
    expect(prefs.disabledToolNames.has("send_review_request")).toBe(false);
    expect(isEmailCapabilityEnabled("review_requests", {})).toBe(true);
  });

  it("hides send_review_request when the Settings matrix turned reviews off", () => {
    const prefs = buildProviderToolPrefs(
      {},
      { customerCommunication: { reviewRequests: false } },
    );
    expect(prefs.disabledToolNames.has("send_review_request")).toBe(true);
    expect(
      isEmailCapabilityEnabled("review_requests", {
        customerCommunication: { reviewRequests: false },
      }),
    ).toBe(false);
  });

  it("ignores a stale hidden review_requests_agent entry while the setting is on", () => {
    const prefs = buildProviderToolPrefs(
      { disabled: ["review_requests_agent"] },
      {},
      { reviewRequests: true },
    );
    expect(prefs.disabledToolNames.has("send_review_request")).toBe(false);
  });

  it("keeps send_review_request when reviews are opted in", () => {
    const prefs = buildProviderToolPrefs({}, { reviews: { enabled: true } }, { reviewRequests: true });
    expect(prefs.disabledToolNames.has("send_review_request")).toBe(false);
  });

  it("hides send_review_request on a plan without review requests (Free)", () => {
    expect(
      buildProviderToolPrefs({}, {}, { reviewRequests: false }).disabledToolNames.has(
        "send_review_request",
      ),
    ).toBe(true);
    expect(
      buildProviderToolPrefs({}, {}).disabledToolNames.has("send_review_request"),
    ).toBe(true);
  });

  it("reads opt-in email toggles as off by default", () => {
    expect(isEmailCapabilityEnabled("quote_follow_ups", {})).toBe(false);
    expect(
      isEmailCapabilityEnabled("quote_follow_ups", {
        email: { quoteFollowUps: true },
      }),
    ).toBe(true);
  });
});
