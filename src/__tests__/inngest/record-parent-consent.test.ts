import { describe, it, expect, vi } from "vitest";

const mockRecordParentConsent = vi.hoisted(() => vi.fn());

vi.mock("@/lib/parent-consent/record-consent", () => ({
  recordParentConsent: mockRecordParentConsent,
}));

// Make createFunction synchronous so we can invoke the handler directly.
vi.mock("@/lib/inngest", () => ({
  inngest: {
    createFunction: vi.fn(
      (
        _opts: { id: string },
        _trigger: unknown,
        handler: (args: unknown) => unknown,
      ) => Object.assign((args: unknown) => handler(args), { fn: handler }),
    ),
    send: vi.fn(),
  },
}));

import { recordParentConsentFn } from "@/inngest/functions/record-parent-consent";

function makeStep() {
  return {
    run: vi.fn().mockImplementation(async (_name: string, fn: () => unknown) => fn()),
  };
}

function invoke(data: Record<string, unknown>) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (recordParentConsentFn as any)["fn"]({ event: { data }, step: makeStep() });
}

describe("recordParentConsentFn", () => {
  it("delegates to recordParentConsent with the event payload", async () => {
    mockRecordParentConsent.mockResolvedValueOnce({ status: "recorded", consentRecordId: "r1" });

    const result = await invoke({
      kind: "consent_submitted",
      providerProfileId: "provider-1",
      parentPhone: "+14045550100",
    });

    expect(mockRecordParentConsent).toHaveBeenCalledWith({
      kind: "consent_submitted",
      providerProfileId: "provider-1",
      parentPhone: "+14045550100",
    });
    expect(result).toEqual({ status: "recorded", consentRecordId: "r1" });
  });
});
