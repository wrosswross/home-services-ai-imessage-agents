import { describe, it, expect, vi, beforeEach } from "vitest";

const { callClaude } = vi.hoisted(() => ({ callClaude: vi.fn() }));
vi.mock("@/lib/claude", () => ({ callClaude, CLAUDE_HAIKU: "claude-haiku-5-5", computeCostMicros: () => 10 }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { EXTRACT_BATCH_SIZE, extractFreeText, extractKey } from "@/lib/import/extract-free-text";
import { redactForModel } from "@/lib/import/redact-for-model";
import type { Ctx } from "@/lib/resolver";

const ctx = Object.freeze({ tenantId: "tenant-1" }) as unknown as Ctx;

const respond = (name: string, results: unknown[]) => ({
  content: null,
  toolUses: [{ id: "t", name, input: { results } }],
  rawAssistantContent: [],
  stopReason: "tool_use",
  usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, cacheCreationTokens: 0 },
});

const base = { services: ["Lawn mowing"], dateOrder: "mdy" as const, knownAddresses: ["Lakeview Ter"] };

beforeEach(() => {
  callClaude.mockReset();
});

describe("redactForModel", () => {
  it("removes phones, emails, street addresses and known address strings", () => {
    expect(redactForModel("Paid by Dana 404-555-0101 dana@example.com at 118 Peachtree Way, Brookhaven, GA 30319 $55.00")).toBe(
      "Paid by Dana [phone] [email] at [address] $55.00",
    );
    expect(redactForModel("cleanup at the Lakeview Ter rental", ["Lakeview Ter"])).toBe("cleanup at the [address] rental");
    expect(redactForModel("PO Box 22 then $40 cash 3/4/25")).toBe("[address] then $40 cash 3/4/25");
  });
  it("keeps amounts, dates and plain work words", () => {
    expect(redactForModel("Mow x2 $45.00; Edge $10.00 on 03/14/2025")).toBe("Mow x2 $45.00; Edge $10.00 on 03/14/2025");
  });
});

describe("extractFreeText", () => {
  it("never puts a phone, email or address in the prompt", async () => {
    callClaude.mockResolvedValue(respond("record_payments", []));
    await extractFreeText(ctx, {
      ...base,
      requests: { payment_history: ["Venmo from 404-555-0101 $60, card jane.doe@example.com $40 at 12 Oak St"] },
    });
    const prompt = JSON.stringify(callClaude.mock.calls[0]![0].messages);
    expect(prompt).not.toMatch(/555/);
    expect(prompt).not.toMatch(/jane\.doe/);
    expect(prompt).not.toMatch(/12 Oak St/);
    expect(prompt).toContain("$60");
  });

  it("parses amounts and dates from verbatim spans in code, and refuses invented ones", async () => {
    const text = "Paid half 3/2 by Zelle ($60) and the rest 3/9 cash ($60)";
    callClaude.mockResolvedValueOnce(
      respond("record_payments", [
        {
          index: 0,
          confidence: 0.9,
          payments: [
            { amountText: "$60", dateText: null, methodText: "Zelle" },
            { amountText: "$60", dateText: null, methodText: "cash" },
          ],
        },
        { index: 1, confidence: 0.9, payments: [{ amountText: "$75.00", dateText: null, methodText: null }] },
      ]),
    );
    const out = await extractFreeText(ctx, { ...base, requests: { payment_history: [text, "settled up in full"] } });
    expect(out.results.get(extractKey("payment_history", text))).toEqual({
      kind: "payment_history",
      confidence: 0.9,
      value: [
        { date: null, method: "zelle", amountCents: 6000 },
        { date: null, method: "cash", amountCents: 6000 },
      ],
    });
    // "$75.00" is not in "settled up in full": the model invented it, so nothing is read.
    expect(out.unread).toEqual([{ kind: "payment_history", text: "settled up in full" }]);
  });

  it("sends distinct strings only, 50 per call", async () => {
    callClaude.mockImplementation(async () => respond("record_services", []));
    const texts = Array.from({ length: 120 }, (_, i) => `Job ${i % 110}`);
    const out = await extractFreeText(ctx, { ...base, requests: { service: texts } });
    expect(callClaude).toHaveBeenCalledTimes(Math.ceil(110 / EXTRACT_BATCH_SIZE));
    for (const call of callClaude.mock.calls) {
      expect(call[0].messages[0].content.split("\n").length).toBeLessThanOrEqual(EXTRACT_BATCH_SIZE);
      expect(call[0]).toMatchObject({ model: "claude-haiku-5-5", toolChoice: { type: "tool", name: "record_services" }, ctx });
    }
    expect(out.costMicros).toBe(30);
  });

  it("reads schedules and service matches with their confidence", async () => {
    callClaude
      .mockResolvedValueOnce(respond("record_services", [{ index: 0, confidence: 0.5, service: "Lawn mowing", isNew: false }]))
      .mockResolvedValueOnce(respond("record_schedules", [{ index: 0, confidence: 0.8, unit: "week", interval: 2, weekday: 2, monthDay: null }]));
    const out = await extractFreeText(ctx, { ...base, requests: { service: ["Cut grass"], recurrence: ["every other Tues during season"] } });
    expect(out.results.get(extractKey("service", "Cut grass"))).toMatchObject({ confidence: 0.5, value: { service: "Lawn mowing", isNew: false } });
    expect(out.results.get(extractKey("recurrence", "every other Tues during season"))).toMatchObject({ value: { unit: "week", interval: 2, weekday: 2 } });
  });

  it("marks everything unread when the model fails", async () => {
    callClaude.mockRejectedValueOnce(new Error("overloaded"));
    const out = await extractFreeText(ctx, { ...base, requests: { line_items: ["Mow + edge (both yards) 45"] } });
    expect(out.unread).toHaveLength(1);
  });
});
