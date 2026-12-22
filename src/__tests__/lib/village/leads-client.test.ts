// Comms reads and changes leads only through Village's
// signed routes.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockCallRecords = vi.hoisted(() => vi.fn());
vi.mock("@/lib/village/records-client", () => ({ callRecords: mockCallRecords }));

import {
  findLeads,
  fitIdempotencyKey,
  listFollowUpLeads,
  recordLeadText,
  restoreLead,
  setLeadStatus,
} from "@/lib/village/leads-client";

const ok = (body: Record<string, unknown>) => ({ ok: true, status: 200, replayed: false, body: { contractVersion: 1, ok: true, ...body } });
const lead = { id: "l1", customerId: "c1", customerName: "Chris", status: "quoted", open: true, createdAt: "2026-11-17T00:00:00.000Z", history: [], quote: null };

beforeEach(() => vi.clearAllMocks());

describe("leads client", () => {
  it("hashes a long key instead of cutting it, so two long keys never collide", () => {
    const a = fitIdempotencyKey(`lead-activity:${"x".repeat(120)}:a`);
    const b = fitIdempotencyKey(`lead-activity:${"x".repeat(120)}:b`);
    expect(a.length).toBeLessThanOrEqual(100);
    expect(a).not.toBe(b);
    expect(fitIdempotencyKey("short")).toBe("short");
  });

  it("posts a text to leads/text with a fitted key", async () => {
    mockCallRecords.mockResolvedValue(ok({ action: "created", leadId: "l1" }));
    const res = await recordLeadText("t1", { phone: "+14045550101", direction: "inbound", text: "hi" }, "k".repeat(150));
    expect(mockCallRecords).toHaveBeenCalledWith({
      tenantId: "t1",
      method: "POST",
      path: "/leads/text",
      body: { phone: "+14045550101", direction: "inbound", channel: "text", text: "hi" },
      idempotencyKey: fitIdempotencyKey("k".repeat(150)),
    });
    expect(res.ok && res.result).toEqual({ action: "created", leadId: "l1" });
  });

  it("finds leads by name and drops malformed rows", async () => {
    mockCallRecords.mockResolvedValue(ok({ leads: [lead, { id: "bad" }, { ...lead, status: "lost" }] }));
    const res = await findLeads("t1", { name: "chris patel", includeClosed: true });
    expect(mockCallRecords.mock.calls[0]![0].path).toBe("/leads?name=chris+patel&includeClosed=1");
    expect(res.ok && res.leads.map((l) => l.id)).toEqual(["l1"]);
  });

  it("lists follow-ups and sets status with the before state", async () => {
    mockCallRecords.mockResolvedValueOnce(ok({ leads: [lead] }));
    const list = await listFollowUpLeads("t1");
    expect(list.ok && list.leads).toHaveLength(1);

    mockCallRecords.mockResolvedValueOnce(ok({ before: { status: "quoted", outcomeReason: null, outcomeNote: null }, lead }));
    const set = await setLeadStatus("t1", "l1", { status: "unresponsive" }, "key-1");
    expect(mockCallRecords.mock.calls[1]![0]).toMatchObject({ path: "/leads/l1/status", body: { status: "unresponsive" }, idempotencyKey: "key-1" });
    expect(set.ok && set.before?.status).toBe("quoted");
  });

  it("posts an Undo to leads/[id]/restore with the full prior state", async () => {
    mockCallRecords.mockResolvedValue(ok({ lead }));
    const prior = { status: "quoted" as const, outcomeReason: null, outcomeNote: null, byHand: false, outcomeAt: null };
    const res = await restoreLead("t1", "l1", { changeId: "c1", expectedStatus: "declined", prior }, "key-2");
    expect(mockCallRecords).toHaveBeenCalledWith({
      tenantId: "t1",
      method: "POST",
      path: "/leads/l1/restore",
      body: { changeId: "c1", expectedStatus: "declined", prior },
      idempotencyKey: "key-2",
    });
    expect(res.ok && res.lead?.id).toBe("l1");
  });
});

