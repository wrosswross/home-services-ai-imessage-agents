import { describe, it, expect } from "vitest";

import { ctxStore, requireCtx } from "@/lib/context";
import type { Ctx } from "@/lib/resolver";

// Minimal Ctx fixture: fields not used by context.ts itself.
function makeCtx(id: string): Ctx {
  return Object.freeze({
    conversationId: id,
    mode: "provider_dm" as const,
    channel: "sms" as const,
    tenantId: "tenant-1",
    actorId: "actor-1",
    role: "provider" as const,
    participants: Object.freeze([]),
    scopedToProviderProfileId: null,
  });
}

describe("requireCtx", () => {
  it("throws with a clear message when called outside a run", () => {
    expect(() => requireCtx()).toThrow(
      "No context available. Tool implementations MUST run inside ctxStore.run()",
    );
  });

  it("returns the ctx when called inside ctxStore.run()", () => {
    const ctx = makeCtx("conv-1");
    let captured: Ctx | undefined;

    ctxStore.run(ctx, () => {
      captured = requireCtx();
    });

    expect(captured).toBe(ctx);
    expect(captured?.conversationId).toBe("conv-1");
  });

  it("inner run wins inside nested runs; outer ctx resumes outside", () => {
    const outer = makeCtx("outer");
    const inner = makeCtx("inner");

    let insideInner: string | undefined;
    let afterInner: string | undefined;

    ctxStore.run(outer, () => {
      ctxStore.run(inner, () => {
        insideInner = requireCtx().conversationId;
      });
      afterInner = requireCtx().conversationId;
    });

    expect(insideInner).toBe("inner");
    expect(afterInner).toBe("outer");
  });

  it("parallel async branches do not leak context between them", async () => {
    const ctxA = makeCtx("branch-A");
    const ctxB = makeCtx("branch-B");

    const results: string[] = [];

    async function runBranch(ctx: Ctx, delay: number): Promise<void> {
      await ctxStore.run(ctx, async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, delay));
        results.push(requireCtx().conversationId);
      });
    }

    await Promise.all([runBranch(ctxA, 10), runBranch(ctxB, 5)]);

    // Both branches should see their own ctx regardless of execution order.
    expect(results).toContain("branch-A");
    expect(results).toContain("branch-B");
    expect(results).toHaveLength(2);
  });
});
