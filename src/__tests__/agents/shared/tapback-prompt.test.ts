import { describe, expect, it } from "vitest";

import {
  GROUP_TAPBACK_NOTE,
  TAPBACK_PROMPT_BLOCK,
  withTapbackPrompt,
} from "@/agents/shared/tapback-prompt";
import {
  buildHomeownerDynamicContext,
  HOMEOWNER_STATIC_PROMPT,
} from "@/agents/homeowner/system-prompt";
import { buildProviderSystemPrompt } from "@/agents/provider/system-prompt";

const CTX = Object.freeze({
  conversationId: "conv-1",
  mode: "homeowner_dm" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "actor-1",
  role: "homeowner" as const,
  participants: Object.freeze([]),
  scopedToProviderProfileId: null,
});

describe("TAPBACK_PROMPT_BLOCK", () => {
  it("teaches the control line and when a tapback fits", () => {
    expect(TAPBACK_PROMPT_BLOCK).toContain("TAPBACK: love");
    expect(TAPBACK_PROMPT_BLOCK).toMatch(/photo of their work/);
    expect(TAPBACK_PROMPT_BLOCK).toMatch(/then keep going in words/);
    expect(TAPBACK_PROMPT_BLOCK).toMatch(/never tapback two messages in a row/);
    expect(TAPBACK_PROMPT_BLOCK).toMatch(/one emoji/);
  });

  it("has no em or en dashes", () => {
    expect(TAPBACK_PROMPT_BLOCK).not.toMatch(/[–—]/);
  });
});

describe("tapback guidance placement", () => {
  it("homeowner: only in the dynamic context, only for SMS turns that can tapback", () => {
    expect(HOMEOWNER_STATIC_PROMPT).not.toContain("TAPBACK:");
    expect(
      buildHomeownerDynamicContext(CTX, null, null, "sms", { tapbacks: true }),
    ).toContain(TAPBACK_PROMPT_BLOCK);
    expect(buildHomeownerDynamicContext(CTX, null, null, "sms")).not.toContain("TAPBACK:");
    expect(
      buildHomeownerDynamicContext(CTX, null, null, "email", { tapbacks: true }),
    ).not.toContain("TAPBACK:");
  });

  it("provider: only in the uncached block, only for SMS turns that can tapback", () => {
    const providerCtx = { ...CTX, mode: "provider_dm" as const, role: "provider" as const };
    const on = buildProviderSystemPrompt(providerCtx, null, null, null, "sms", undefined, {
      tapbacks: true,
    });
    expect(on[0]!.text).not.toContain("TAPBACK:");
    expect(on[1]!.text).toContain(TAPBACK_PROMPT_BLOCK);

    const off = buildProviderSystemPrompt(providerCtx, null, null, null, "sms");
    expect(off[1]!.text).not.toContain("TAPBACK:");
  });
});

describe("withTapbackPrompt", () => {
  it("leaves the prompt alone when the turn cannot tapback", () => {
    expect(withTapbackPrompt("base", { enabled: false })).toBe("base");
  });

  it("appends the block to a string prompt, with the group note for groups", () => {
    const dm = withTapbackPrompt("base", { enabled: true });
    expect(dm).toContain("TAPBACK: love");
    expect(dm).not.toContain(GROUP_TAPBACK_NOTE);
    expect(withTapbackPrompt("base", { enabled: true, group: true })).toContain(
      GROUP_TAPBACK_NOTE,
    );
  });

  it("adds an uncached block to a block prompt", () => {
    const blocks = withTapbackPrompt(
      [{ type: "text" as const, text: "static", cache_control: { type: "ephemeral" as const } }],
      { enabled: true },
    );
    expect(blocks).toHaveLength(2);
    expect(blocks[1]).toEqual({ type: "text", text: expect.stringContaining("TAPBACK:") });
  });
});
