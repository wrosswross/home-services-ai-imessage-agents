import { beforeEach, describe, expect, it, vi } from "vitest";

const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockEnv = vi.hoisted(() => ({ INTERNAL_TEST_PHONES: undefined as string | undefined }));

vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: mockQueryRaw } }));
vi.mock("@/lib/env", () => ({ env: mockEnv }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import {
  internalTestPhones,
  isTestLeadPhone,
  phoneDigitVariants,
} from "@/lib/inbox/test-lead-phone";

const TENANT = "11111111-1111-4111-8111-111111111111";
const WILL = "+14041000006";

beforeEach(() => {
  vi.clearAllMocks();
  mockEnv.INTERNAL_TEST_PHONES = undefined;
});

describe("isTestLeadPhone", () => {
  it("marks a number on a Village account as a test lead", async () => {
    mockQueryRaw.mockResolvedValue([{ is_account: true, is_real_customer: false }]);
    await expect(isTestLeadPhone(TENANT, WILL)).resolves.toBe(true);
  });

  it("leaves a real customer number alone", async () => {
    mockQueryRaw.mockResolvedValue([{ is_account: false, is_real_customer: false }]);
    await expect(isTestLeadPhone(TENANT, "+17701000002")).resolves.toBe(false);
  });

  it("treats a Village user who is a real customer of this business as a real lead", async () => {
    mockQueryRaw.mockResolvedValue([{ is_account: true, is_real_customer: true }]);
    await expect(isTestLeadPhone(TENANT, WILL)).resolves.toBe(false);
  });

  it("marks INTERNAL_TEST_PHONES without a lookup", async () => {
    mockEnv.INTERNAL_TEST_PHONES = " (404) 555-0199 , +14045550100";
    await expect(isTestLeadPhone(TENANT, "+14045550199")).resolves.toBe(true);
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });

  it("fails open when the lookup errors, so a real lead is never hidden", async () => {
    mockQueryRaw.mockRejectedValue(new Error("db down"));
    await expect(isTestLeadPhone(TENANT, WILL)).resolves.toBe(false);
  });
});

describe("helpers", () => {
  it("matches US numbers stored with or without the leading 1", () => {
    expect(phoneDigitVariants(WILL)).toEqual(["14041000006", "4041000006"]);
    expect(phoneDigitVariants("+380501234567")).toEqual(["380501234567"]);
  });

  it("normalizes the env list and skips junk", () => {
    expect([...internalTestPhones("4045550199, nope, +1 404 555 0100")]).toEqual([
      "+14045550199",
      "+14045550100",
    ]);
  });
});
