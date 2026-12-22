import { beforeEach, describe, expect, it, vi } from "vitest";

const deleteMany = vi.fn((a: unknown) => ({ op: "deleteMany", a }));
const create = vi.fn((a: unknown) => ({ op: "create", a }));
const transaction = vi.fn(async (ops: unknown[]) => ops);
const checkMcpRateLimit = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    mcpSetupDraft: {
      deleteMany: (a: unknown) => deleteMany(a),
      create: (a: unknown) => create(a),
    },
    $transaction: (ops: unknown[]) => transaction(ops),
  },
}));
vi.mock("@/records/lib/mcp/rate-limit", () => ({
  checkMcpRateLimit: (...a: unknown[]) => checkMcpRateLimit(...a),
}));
vi.mock("@/records/lib/site-url", () => ({ getSiteUrl: () => "https://village.example.com" }));

import { saveSetupDraft } from "@/records/lib/mcp/tools/setup-draft";

const answers = {
  businessName: "Avery's Junk Haulin' LLC",
  services: [{ name: "Full truckload", basePriceCents: 45000 }],
  serviceAreaZips: ["11211"],
  weeklyHours: [
    { dayOfWeek: 1, start: "07:30", end: "09:30" },
    { dayOfWeek: 1, start: "20:00", end: "22:00" },
  ],
  phone: "(404) 555-0101",
  firstName: "Avery",
  lastName: "Reyes",
  email: "Avery@Example.com",
};

const payload = (res: { content: { text: string }[] }) => JSON.parse(res.content[0]!.text);

describe("save_setup_draft", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    checkMcpRateLimit.mockResolvedValue({ ok: true });
  });

  it("holds one draft per phone, keyed by the normalized number", async () => {
    const res = await saveSetupDraft(answers);
    expect(payload(res)).toMatchObject({ draftSaved: true, phone: "+14045550101" });
    expect(deleteMany).toHaveBeenCalledWith({
      where: { phoneE164: "+14045550101", claimedAt: null },
    });
    const data = (create.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    expect(data).toMatchObject({
      phoneE164: "+14045550101",
      email: "avery@example.com",
      firstName: "Avery",
      businessName: "Avery's Junk Haulin' LLC",
    });
    expect((data.expiresAt as Date).getTime()).toBeGreaterThan(Date.now() + 23 * 3_600_000);
    expect(data.answers).toMatchObject({ phone: "+14045550101", serviceAreaZips: ["11211"] });
    expect(data.answers).not.toHaveProperty("email");
  });

  it("rejects a bad phone, bad hours or missing identity before writing", async () => {
    for (const bad of [
      { ...answers, phone: "12" },
      { ...answers, weeklyHours: [{ dayOfWeek: 1, start: "10:00", end: "09:00" }] },
      { ...answers, email: "not-an-email" },
    ]) {
      const res = await saveSetupDraft(bad);
      expect("isError" in res && res.isError).toBe(true);
    }
    expect(transaction).not.toHaveBeenCalled();
  });

  it("is rate limited per phone", async () => {
    checkMcpRateLimit.mockResolvedValue({ ok: false, retryAfterSec: 120 });
    const res = await saveSetupDraft(answers);
    expect("isError" in res && res.isError).toBe(true);
    expect(checkMcpRateLimit).toHaveBeenCalledWith(
      "intake-draft:+14045550101",
      expect.any(Number),
      expect.any(Number),
    );
    expect(transaction).not.toHaveBeenCalled();
  });
});
