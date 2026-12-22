import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import {
  FIRST_SESSION_HOMEOWNER_FALLBACK_REPLY,
  PROSPECT_FALLBACK_REPLY,
  firstSessionSilenceFallback,
  isDeliverableReply,
  prospectFallbackReply,
} from "@/lib/first-session/fallback";

const EMPTY_DRAFT = {
  firstName: null,
  lastName: null,
  businessName: null,
  email: null,
  serviceArea: null,
  services: [],
  signupLinkSentAt: null,
} as never;

function draft(fields: Record<string, unknown>) {
  return { ...(EMPTY_DRAFT as object), ...fields } as never;
}

const JOIN = { join: true };
const NAMED = {
  services: ["Lawn care"],
  businessName: "Fresh Cut",
  firstName: "Nick",
  lastName: "Smith",
};

describe("prospectFallbackReply", () => {
  it("walks the JOIN signup order", () => {
    expect(prospectFallbackReply(EMPTY_DRAFT, JOIN)).toMatch(
      /What kind of work do you do\?$/,
    );
    expect(
      prospectFallbackReply(draft({ services: ["Lawn care"] }), JOIN),
    ).toMatch(/What's your business called\?$/);
    expect(
      prospectFallbackReply(
        draft({ services: ["Lawn care"], businessName: "Fresh Cut" }),
        JOIN,
      ),
    ).toMatch(/What area do you work in\?$/);
    expect(prospectFallbackReply(draft(NAMED), JOIN)).toMatch(
      /What area do you work in\?$/,
    );
    expect(
      prospectFallbackReply(draft({ ...NAMED, serviceArea: "Carmel" }), JOIN),
    ).toMatch(/best email/);
  });

  it("asks to resend once everything is in, the link is out, or it isn't JOIN", () => {
    const full = draft({
      ...NAMED,
      serviceArea: "Carmel",
      email: "nick@example.com",
    });
    expect(prospectFallbackReply(full, JOIN)).toBe(PROSPECT_FALLBACK_REPLY);
    expect(
      prospectFallbackReply(draft({ signupLinkSentAt: new Date() }), JOIN),
    ).toBe(PROSPECT_FALLBACK_REPLY);
    expect(prospectFallbackReply(EMPTY_DRAFT, { join: false })).toBe(
      PROSPECT_FALLBACK_REPLY,
    );
  });

  it("has no em or en dashes in any fallback copy", () => {
    for (const text of [
      PROSPECT_FALLBACK_REPLY,
      FIRST_SESSION_HOMEOWNER_FALLBACK_REPLY,
      prospectFallbackReply(EMPTY_DRAFT, JOIN),
    ]) {
      expect(text).not.toMatch(/—|–/);
    }
  });
});

describe("firstSessionSilenceFallback", () => {
  it("covers prospect and homeowner handoff turns only", () => {
    expect(firstSessionSilenceFallback({ action: "prospect" })).toBe(
      PROSPECT_FALLBACK_REPLY,
    );
    expect(
      firstSessionSilenceFallback({ action: "homeowner", leftover: "2" }),
    ).toBe(FIRST_SESSION_HOMEOWNER_FALLBACK_REPLY);
    expect(firstSessionSilenceFallback({ action: "skip" })).toBeNull();
    expect(firstSessionSilenceFallback(null)).toBeNull();
  });

  it("stays quiet after a closer like \"Awesome 😎\"", () => {
    expect(firstSessionSilenceFallback({ action: "prospect" }, "Awesome 😎")).toBeNull();
    expect(firstSessionSilenceFallback({ action: "prospect" }, "Ok kool")).toBeNull();
    expect(firstSessionSilenceFallback({ action: "prospect" }, "Can you assist")).toBe(
      PROSPECT_FALLBACK_REPLY,
    );
  });
});

describe("isDeliverableReply", () => {
  it("rejects empty and control-only text", () => {
    expect(isDeliverableReply(null)).toBe(false);
    expect(isDeliverableReply("   ")).toBe(false);
    expect(isDeliverableReply("SILENT")).toBe(false);
    expect(isDeliverableReply("What's your business called?")).toBe(true);
  });
});
