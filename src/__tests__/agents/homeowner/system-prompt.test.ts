import { describe, it, expect } from "vitest";

import {
  buildHomeownerSystemPrompt,
  HOMEOWNER_STATIC_PROMPT,
  type HomeownerMemoryOptions,
} from "@/agents/homeowner/system-prompt";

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

describe("buildHomeownerSystemPrompt", () => {
  it("includes homeowner first name when known", () => {
    const prompt = buildHomeownerSystemPrompt(
      BASE_CTX,
      { firstName: "Mary", lastName: "Chen", zip: null },
      null,
    );
    expect(prompt).toContain("Mary");
  });

  it("includes zip when known", () => {
    const prompt = buildHomeownerSystemPrompt(
      BASE_CTX,
      { firstName: null, lastName: null, zip: "30301" },
      null,
    );
    expect(prompt).toContain("30301");
  });

  it("includes collectedFacts in context block", () => {
    const prompt = buildHomeownerSystemPrompt(
      BASE_CTX,
      { firstName: null, lastName: null, zip: null },
      { collectedFacts: { issue_description: "leaky faucet" }, activeNeed: null },
    );
    expect(prompt).toMatch(/leaky faucet/i);
  });

  it("always contains the 'Do NOT diagnose' hard constraint", () => {
    const prompt = buildHomeownerSystemPrompt(BASE_CTX, null, null);
    expect(prompt).toMatch(/Do NOT diagnose/);
  });

  it("always contains the 'one question' style rule", () => {
    const prompt = buildHomeownerSystemPrompt(BASE_CTX, null, null);
    expect(prompt).toMatch(/ONE question/i);
  });

  it("always contains the 'do not recommend' constraint", () => {
    const prompt = buildHomeownerSystemPrompt(BASE_CTX, null, null);
    expect(prompt).toMatch(/find_local_pros/);
  });

  it("always contains the 'do not claim to be human' rule", () => {
    const prompt = buildHomeownerSystemPrompt(BASE_CTX, null, null);
    expect(prompt).toMatch(/Do NOT claim to be a human/);
  });

  it("works gracefully when all optional fields are null", () => {
    const prompt = buildHomeownerSystemPrompt(BASE_CTX, null, null);
    expect(prompt).toContain("You are Village");
    expect(prompt.length).toBeGreaterThan(100);
  });

  it("includes email style rules when channel is email", () => {
    const prompt = buildHomeownerSystemPrompt(BASE_CTX, null, null, "email");
    expect(prompt).toMatch(/paragraphs/i);
  });

  it("includes SMS style rules when channel is sms", () => {
    const prompt = buildHomeownerSystemPrompt(BASE_CTX, null, null, "sms");
    expect(prompt).toMatch(/160/);
  });

  it("defaults to SMS style rules when channel is omitted", () => {
    const prompt = buildHomeownerSystemPrompt(BASE_CTX, null, null);
    expect(prompt).toMatch(/160/);
  });

  it("contains provider context instructions in static prompt", () => {
    const prompt = buildHomeownerSystemPrompt(BASE_CTX, null, null);
    expect(prompt).toContain("name the business in your first");
  });

  it("includes provider context when memoryOptions are provided", () => {
    const memoryOptions: HomeownerMemoryOptions = {
      providerContext: "## Context: Karen\n\nPrefers Thursday mornings.",
      directivesContext: "## Standing instructions\n\n- Minimum job is $150",
      multiProviderContext: "## Multi-provider awareness\n\nThis homeowner works with multiple providers.",
    };
    const prompt = buildHomeownerSystemPrompt(
      BASE_CTX,
      null,
      null,
      "sms",
      memoryOptions,
    );
    expect(prompt).toContain("## Context: Karen");
    expect(prompt).toContain("## Standing instructions");
    expect(prompt).toContain("## Multi-provider awareness");
  });

  it("does not include memory sections when memoryOptions are omitted", () => {
    const prompt = buildHomeownerSystemPrompt(BASE_CTX, null, null);
    expect(prompt).not.toContain("## Context:");
    expect(prompt).not.toContain("## Standing instructions");
    expect(prompt).not.toContain("## Multi-provider awareness");
  });
});

describe("HOMEOWNER_STATIC_PROMPT", () => {
  it("does not contain 160-character SMS guidance (moved to dynamic context)", () => {
    expect(HOMEOWNER_STATIC_PROMPT).not.toMatch(/160 characters/);
  });
});

describe("direct first-reply thread", () => {
  const marker = {
    tenantId: "tenant-p",
    leadId: "lead-1",
    customerActorId: "actor-1",
    customerPhoneE164: "+14045550123",
    startedAt: "2026-11-11T12:00:00.000Z",
  };

  it("tells the agent to keep the business's voice and how the owner joins, without dumping the marker", () => {
    const prompt = buildHomeownerSystemPrompt(
      BASE_CTX,
      { firstName: "Sarah", lastName: null, zip: null },
      { activeNeed: null, collectedFacts: { first_reply_direct: marker } },
    );
    expect(prompt).toContain("## Direct text from the business");
    expect(prompt).toContain("never claim to be the owner yourself");
    expect(prompt).toContain("customerAskedForPerson=true");
    expect(prompt).not.toContain("first reply direct:");
    expect(prompt).not.toContain("[object Object]");
  });

  it("drops the block once the chat moved to a group", () => {
    const prompt = buildHomeownerSystemPrompt(
      BASE_CTX,
      { firstName: "Sarah", lastName: null, zip: null },
      { activeNeed: null, collectedFacts: { first_reply_direct: { ...marker, movedToGroupAt: "t" } } },
    );
    expect(prompt).not.toContain("## Direct text from the business");
  });
});
