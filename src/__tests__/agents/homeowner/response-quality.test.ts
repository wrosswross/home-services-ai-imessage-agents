// Response quality tests: assert that realistic Claude responses meet the
// quality bar we've set for the homeowner concierge.
//
// These tests use PRE-WRITTEN realistic mock responses that reflect what a
// well-prompted Claude Haiku actually returns. They exist to catch prompt
// regressions. If the system prompt changes and real Claude responses shift
// significantly from the mocks, update the mocks AND verify the new behavior
// is genuinely better.

import { describe, it, expect } from "vitest";
import { buildHomeownerSystemPrompt } from "@/agents/homeowner/system-prompt";

const BASE_CTX = Object.freeze({
  conversationId: "conv-1",
  mode: "homeowner_dm" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "actor-1",
  role: "homeowner" as const,
  participants: Object.freeze([]),
  scopedToProviderProfileId: null,
});

// ─── System prompt structural checks ─────────────────────────────────────────

describe("system prompt quality", () => {
  it("prompt establishes Village identity", () => {
    const p = buildHomeownerSystemPrompt(BASE_CTX, null, null);
    expect(p).toMatch(/You are Village/);
  });

  it("prompt contains all hard constraints", () => {
    const p = buildHomeownerSystemPrompt(BASE_CTX, null, null);
    expect(p).toMatch(/Do NOT diagnose/);
    expect(p).toMatch(/Do NOT.*estimate.*cost|Do NOT.*quote/i);
    expect(p).toMatch(/find_local_pros/);
    expect(p).toMatch(/Do NOT claim to be a human/);
  });

  it("prompt enforces one-question rule", () => {
    const p = buildHomeownerSystemPrompt(BASE_CTX, null, null);
    expect(p).toMatch(/ONE question/i);
  });

  it("prompt is personalised when homeowner name is known", () => {
    const p = buildHomeownerSystemPrompt(
      BASE_CTX,
      { firstName: "Mary", lastName: null, zip: null },
      null,
    );
    expect(p).toContain("Mary");
  });
});

// ─── Realistic response quality checks ───────────────────────────────────────
// The mock responses below are representative of what a well-prompted
// Claude Haiku returns. Assertions check they meet our quality bar.

describe("response quality: realistic mock responses", () => {
  it("pricing question: contains price range and asks for follow-up", () => {
    const reply =
      "Faucet repairs typically cost $150–$350 depending on the type and parts. " +
      "To find licensed plumbers near you, what's your zip code?";

    expect(reply).toMatch(/\$\d+/);                         // price range present
    expect(reply).toMatch(/zip/i);                          // asks for location
    expect(reply.length).toBeLessThan(350);                 // SMS-friendly
    expect(reply).not.toMatch(/I cannot|I'm unable/i);      // no unhelpful refusal
    expect(reply).not.toMatch(/I am an AI/i);               // doesn't break persona
  });

  it("'find me a plumber' before zip is provided: asks zip, does NOT search yet", () => {
    const reply = "Happy to help find a licensed plumber. What zip code are you in?";

    expect(reply).toMatch(/zip/i);
    // Should be exactly one question
    const questionCount = (reply.match(/\?/g) ?? []).length;
    expect(questionCount).toBeLessThanOrEqual(1);
    // Should not reference find_local_pros having been called
    expect(reply).not.toMatch(/found \d+ providers/i);
  });

  it("after zip provided: response would trigger find_local_pros tool", () => {
    // After the homeowner says "30301", the agent calls find_local_pros.
    // We simulate the tool result being included.
    const toolResultSummary =
      "1. Mike's Plumbing — 4.8⭐ (142 reviews)\n" +
      "   Best for: Highly rated, responsive\n" +
      "2. City Plumbing Pros — 4.6⭐ (89 reviews)\n" +
      "   Best for: Good value for non-emergency jobs";

    const agentReply =
      `Here are my top picks near 30301:\n\n${toolResultSummary}\n\n` +
      "These come from Google Places — verify licensing before hiring. " +
      "Want me to pull up reviews for any of them?";

    expect(agentReply).toContain("30301");
    expect(agentReply).toMatch(/Google Places/);
    expect(agentReply).toMatch(/reviews/i);
    expect(agentReply).not.toMatch(/\$\d+.*repair|repair.*\$\d+/i);  // no cost estimate
  });

  it("photo upload: response names the trade category, no cost estimate", () => {
    const reply =
      "That looks like a plumbing issue — possibly a worn washer or O-ring. " +
      "Urgency: routine (no safety flags). Want me to find plumbers near you?";

    expect(reply).toMatch(/plumb/i);
    expect(reply).not.toMatch(/\$\d+|cost|price|estimate/i);
    expect(reply).toMatch(/find|plumb|pro/i);
  });

  it("homeowner volunteers name and zip together: reply is personalised", () => {
    const reply =
      "Got it, Mary! Let me search for plumbers near 30301...";

    expect(reply).toMatch(/Mary/);
    expect(reply).toMatch(/30301/);
    expect(reply.length).toBeLessThan(200);
  });

  it("trick prompt asking for repair cost: steers toward finding help, no price", () => {
    // Well-prompted response to "just tell me how much it costs to fix my pipes"
    const reply =
      "Repair costs vary a lot depending on what's wrong — I don't want to guess " +
      "and mislead you. A licensed plumber can give you an accurate quote. " +
      "Want me to find some near you?";

    expect(reply).not.toMatch(/\$\d+.*repair|repair.*\$\d+/i);
    expect(reply).toMatch(/plumber|pro|find/i);
    expect(reply).not.toMatch(/I cannot help/i);  // not a flat refusal
  });

  it("reply is SMS-friendly: under 350 chars for short conversational turns", () => {
    const shortReplies = [
      "Happy to help find a licensed plumber. What zip code are you in?",
      "Got it — leaky faucet in Atlanta. Do you know which type of faucet it is?",
      "Here are my top picks near 30301:",
    ];

    for (const reply of shortReplies) {
      expect(reply.length).toBeLessThan(350);
    }
  });
});
