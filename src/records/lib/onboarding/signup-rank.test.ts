import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  allocateNextSignupRank,
  ensureSignupRank,
  isExcludedFromSignupRank,
} from "@/records/lib/onboarding/signup-rank";

function makeTx(overrides: {
  maxRank?: number | null;
  existingRank?: number | null;
  updateCount?: number;
  rereadRank?: number | null;
}) {
  const { maxRank = null, existingRank = null, updateCount = 1, rereadRank = null } = overrides;

  return {
    $executeRaw: vi.fn().mockResolvedValue(undefined),
    providerProfile: {
      aggregate: vi.fn().mockResolvedValue({ _max: { signupRank: maxRank } }),
      findUnique: vi
        .fn()
        .mockResolvedValueOnce(existingRank === undefined ? null : { signupRank: existingRank })
        .mockResolvedValueOnce(rereadRank == null ? null : { signupRank: rereadRank }),
      updateMany: vi.fn().mockResolvedValue({ count: updateCount }),
    },
  };
}

describe("isExcludedFromSignupRank", () => {
  it("excludes synthetic and QA emails", () => {
    expect(isExcludedFromSignupRank("dev@village.example.com")).toBe(true);
    expect(isExcludedFromSignupRank("qa-onboarding-03@village.example.com")).toBe(true);
    expect(isExcludedFromSignupRank("cupertino@village.example.com")).toBe(true);
  });

  it("keeps real customer emails", () => {
    expect(isExcludedFromSignupRank("junkernaughts@example.com")).toBe(false);
    expect(isExcludedFromSignupRank("falanpatel0212@example.com")).toBe(false);
  });
});

describe("allocateNextSignupRank", () => {
  it("returns 1 when no ranks exist yet", async () => {
    const tx = makeTx({ maxRank: null });
    await expect(allocateNextSignupRank(tx as never)).resolves.toBe(1);
    expect(tx.$executeRaw).toHaveBeenCalledOnce();
  });

  it("returns max + 1", async () => {
    const tx = makeTx({ maxRank: 4 });
    await expect(allocateNextSignupRank(tx as never)).resolves.toBe(5);
  });
});

describe("ensureSignupRank", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the existing rank without allocating", async () => {
    const tx = makeTx({ existingRank: 4, maxRank: 4 });
    await expect(ensureSignupRank(tx as never, "p1")).resolves.toBe(4);
    expect(tx.providerProfile.aggregate).not.toHaveBeenCalled();
    expect(tx.providerProfile.updateMany).not.toHaveBeenCalled();
  });

  it("allocates and persists when missing", async () => {
    const tx = makeTx({ existingRank: null, maxRank: 4, updateCount: 1 });
    await expect(ensureSignupRank(tx as never, "p1")).resolves.toBe(5);
    expect(tx.providerProfile.updateMany).toHaveBeenCalledWith({
      where: { id: "p1", signupRank: null },
      data: { signupRank: 5 },
    });
  });

  it("re-reads when a concurrent writer won the update", async () => {
    const tx = makeTx({
      existingRank: null,
      maxRank: 4,
      updateCount: 0,
      rereadRank: 5,
    });
    await expect(ensureSignupRank(tx as never, "p1")).resolves.toBe(5);
  });
});
