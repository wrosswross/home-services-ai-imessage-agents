// Corrections track: Vinny fixes and takes back quotes, expenses and job
// photos through Village, and asks when it can't tell which record is meant.
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  findOpenQuotes: vi.fn(),
  findRecentExpenses: vi.fn(),
  findLivePhotoCards: vi.fn(),
  patchQuote: vi.fn(),
  withdrawQuote: vi.fn(),
  patchExpense: vi.fn(),
  deleteExpense: vi.fn(),
  removeJobPhotos: vi.fn(),
  pending: new Map<string, unknown>(),
  replied: vi.fn(),
  ctx: { tenantId: "tenant-A", conversationId: "conv-1", mode: "provider_dm", role: "provider" } as Record<string, unknown>,
}));

vi.mock("@/lib/context", () => ({ requireCtx: () => m.ctx }));
vi.mock("@/lib/provider/correction-targets", () => ({
  EXPENSE_LOOKBACK_DAYS: 60,
  findOpenQuotes: m.findOpenQuotes,
  findRecentExpenses: m.findRecentExpenses,
  findLivePhotoCards: m.findLivePhotoCards,
}));
vi.mock("@/lib/village/records-client", () => ({
  recordsEditKey: (scope: string) => `key:${scope}`,
  recordsIdempotencyKey: (scope: string) => `key:${scope}`,
  patchQuote: m.patchQuote,
  withdrawQuote: m.withdrawQuote,
  patchExpense: m.patchExpense,
  deleteExpense: m.deleteExpense,
  removeJobPhotos: m.removeJobPhotos,
}));
vi.mock("@/lib/documents/document-delivery", () => ({
  buildDocumentPublicUrl: (kind: string, token: string) => `https://v.test/${kind}s/${token}`,
}));
vi.mock("@/lib/confirm/owner-confirmation", () => ({
  SAME_TURN_REFUSAL: "SAME_TURN",
  ownerRepliedSince: m.replied,
  savePendingConfirm: vi.fn(async (_c: string, key: string, v: unknown) => void m.pending.set(key, v)),
  loadPendingConfirm: vi.fn(async (_c: string, key: string) => m.pending.get(key) ?? null),
  clearPendingConfirm: vi.fn(async (_c: string, key: string) => void m.pending.delete(key)),
}));

import { removeJobPhotos } from "@/lib/tools/provider/booking-page/remove-job-photos";
import { deleteExpense } from "@/lib/tools/provider/delete-expense";
import { updateExpense } from "@/lib/tools/provider/update-expense";
import { updateQuote } from "@/lib/tools/provider/update-quote";
import { withdrawQuote } from "@/lib/tools/provider/withdraw-quote";

type Handler = { handler: (input: unknown, opts: unknown) => Promise<string> };
const run = (tool: unknown, input: unknown) => (tool as Handler).handler(input, null);

const quote = (over: Record<string, unknown> = {}) => ({
  id: "q-1",
  token: "qtok",
  status: "sent",
  totalCents: 30000,
  customerName: "Mike Lee",
  createdAt: new Date("2026-11-22T15:00:00Z"),
  ...over,
});
const summary = (over: Record<string, unknown> = {}) => ({
  id: "q-1",
  token: "qtok",
  status: "sent",
  totalCents: 35000,
  customerName: "Mike Lee",
  ...over,
});
const expense = (over: Record<string, unknown> = {}) => ({
  id: "e-1",
  name: "Gas",
  amountCents: 2400,
  expenseDate: new Date("2026-11-20T00:00:00Z"),
  createdAt: new Date("2026-11-20T15:00:00Z"),
  ...over,
});
const card = (over: Record<string, unknown> = {}) => ({
  id: "p-1",
  name: "Gutter clean in Decatur",
  description: null,
  createdAt: new Date("2026-11-21T15:00:00Z"),
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  m.pending.clear();
  m.ctx = { tenantId: "tenant-A", conversationId: "conv-1", mode: "provider_dm", role: "provider" };
  m.replied.mockResolvedValue(true);
});

describe("update_quote", () => {
  it("fixes the one open quote in place and says nothing was re-sent", async () => {
    m.findOpenQuotes.mockResolvedValue([quote()]);
    m.patchQuote.mockResolvedValue({ ok: true, changed: ["lineItems"], quote: summary() });
    const out = await run(updateQuote, {
      customerName: "Mike",
      lineItems: [{ name: "Gutters", unitPriceCents: 35000, quantity: 1 }],
    });
    expect(m.findOpenQuotes).toHaveBeenCalledWith("tenant-A", { id: undefined, customerName: "Mike" });
    expect(m.patchQuote).toHaveBeenCalledWith(
      "tenant-A",
      "q-1",
      { lineItems: [{ name: "Gutters", unitPriceCents: 35000, quantity: 1, unitLabel: null }] },
      "key:quotes.update",
    );
    expect(out).toMatch(/^OK:/);
    expect(out).toContain("$350");
    expect(out).toContain("nothing new was sent");
  });

  it("asks which one when the customer has two open quotes, and changes nothing", async () => {
    m.findOpenQuotes.mockResolvedValue([quote(), quote({ id: "q-2", totalCents: 50000 })]);
    const out = await run(updateQuote, { customerName: "Mike", notes: "x" });
    expect(out).toContain("ASK FIRST");
    expect(out).toContain("q-2");
    expect(m.patchQuote).not.toHaveBeenCalled();
  });

  it("says so when there is no open quote", async () => {
    m.findOpenQuotes.mockResolvedValue([]);
    const out = await run(updateQuote, { customerName: "Mike", notes: "x" });
    expect(out).toContain("Nothing was changed");
    expect(m.patchQuote).not.toHaveBeenCalled();
  });

  it("reports Village's refusal as FAILED", async () => {
    m.findOpenQuotes.mockResolvedValue([quote()]);
    m.patchQuote.mockResolvedValue({ ok: false, status: 409, code: "unsupported", error: "This quote is accepted", body: {} });
    const out = await run(updateQuote, { customerName: "Mike", notes: "x" });
    expect(out).toMatch(/^FAILED:/);
  });
});

describe("withdraw_quote", () => {
  it("withdraws a sent quote and says the customer wasn't messaged", async () => {
    m.findOpenQuotes.mockResolvedValue([quote()]);
    m.withdrawQuote.mockResolvedValue({ ok: true, withdrawn: true, quote: summary({ status: "withdrawn" }) });
    const out = await run(withdrawQuote, { customerName: "Mike", reason: "wrong customer" });
    expect(m.withdrawQuote).toHaveBeenCalledWith("tenant-A", "q-1", "wrong customer", "key:quotes.withdraw");
    expect(out).toMatch(/^OK:/);
    expect(out).toContain("not messaged");
  });

  it("a draft was never seen by the customer", async () => {
    m.findOpenQuotes.mockResolvedValue([quote({ status: "draft" })]);
    m.withdrawQuote.mockResolvedValue({ ok: true, withdrawn: true, quote: summary({ status: "withdrawn" }) });
    const out = await run(withdrawQuote, { customerName: "Mike", reason: "duplicate" });
    expect(out).toContain("never sent");
  });
});

describe("update_expense / delete_expense", () => {
  it("finds the expense by what it was for and the saved amount, and sends only the new values", async () => {
    m.findRecentExpenses.mockResolvedValue([expense()]);
    m.patchExpense.mockResolvedValue({
      ok: true,
      expense: { id: "e-1", name: "Gas", amountCents: 4200, expenseDate: "2026-11-20", bookingId: null, category: "fuel" },
    });
    const out = await run(updateExpense, { name: "gas", amountCents: 2400, newAmountCents: 4200 });
    expect(m.findRecentExpenses).toHaveBeenCalledWith("tenant-A", { id: undefined, name: "gas", amountCents: 2400 });
    expect(m.patchExpense).toHaveBeenCalledWith("tenant-A", "e-1", { amountCents: 4200 }, "key:expenses.update");
    expect(out).toMatch(/^OK:/);
    expect(out).toContain("$42");
  });

  it("asks which one when two match", async () => {
    m.findRecentExpenses.mockResolvedValue([expense(), expense({ id: "e-2", amountCents: 3000 })]);
    const out = await run(updateExpense, { name: "gas", newAmountCents: 4200 });
    expect(out).toContain("ASK FIRST");
    expect(m.patchExpense).not.toHaveBeenCalled();
  });

  it("won't guess with nothing to go on", async () => {
    const out = await run(deleteExpense, {});
    expect(out).toContain("ASK FIRST");
    expect(m.findRecentExpenses).not.toHaveBeenCalled();
    expect(m.deleteExpense).not.toHaveBeenCalled();
  });

  it("deletes the one that matches", async () => {
    m.findRecentExpenses.mockResolvedValue([expense()]);
    m.deleteExpense.mockResolvedValue({ ok: true, expense: { id: "e-1" } });
    const out = await run(deleteExpense, { name: "gas" });
    expect(m.deleteExpense).toHaveBeenCalledWith("tenant-A", "e-1", "key:expenses.delete");
    expect(out).toMatch(/^OK:/);
  });
});

describe("remove_job_photos", () => {
  it("previews the newest card first and removes nothing", async () => {
    m.findLivePhotoCards.mockResolvedValue([card(), card({ id: "p-2", name: "Older" })]);
    const out = await run(removeJobPhotos, {});
    expect(out).toContain("Gutter clean in Decatur");
    expect(out).toContain("nothing removed yet");
    expect(m.removeJobPhotos).not.toHaveBeenCalled();
  });

  it("asks which card when a hint matches more than one", async () => {
    m.findLivePhotoCards.mockResolvedValue([card(), card({ id: "p-2", name: "Gutter guards" })]);
    const out = await run(removeJobPhotos, { hint: "gutter" });
    expect(out).toContain("ASK FIRST");
    expect(m.pending.size).toBe(0);
  });

  it("removes the previewed card after the owner says yes", async () => {
    m.findLivePhotoCards.mockResolvedValue([card()]);
    await run(removeJobPhotos, { hint: "gutter" });
    m.removeJobPhotos.mockResolvedValue({ ok: true, removed: true, name: "Gutter clean in Decatur" });
    const out = await run(removeJobPhotos, { confirmed: true, projectId: "p-1" });
    expect(m.removeJobPhotos).toHaveBeenCalledWith("tenant-A", "p-1", "key:job_photos.remove");
    expect(out).toMatch(/^OK:/);
  });

  it("refuses a confirm in the same turn as the preview", async () => {
    m.findLivePhotoCards.mockResolvedValue([card()]);
    await run(removeJobPhotos, {});
    m.replied.mockResolvedValue(false);
    expect(await run(removeJobPhotos, { confirmed: true })).toBe("SAME_TURN");
    expect(m.removeJobPhotos).not.toHaveBeenCalled();
  });

  it("refuses a confirm for a card the owner wasn't shown", async () => {
    m.findLivePhotoCards.mockResolvedValue([card()]);
    await run(removeJobPhotos, {});
    const out = await run(removeJobPhotos, { confirmed: true, projectId: "p-9" });
    expect(out).toContain("Not removed");
    expect(m.removeJobPhotos).not.toHaveBeenCalled();
  });

  it("only the owner in their own chat", async () => {
    m.ctx = { ...m.ctx, mode: "team_group", role: "crew" };
    const out = await run(removeJobPhotos, {});
    expect(out).toContain("Only the business owner");
    expect(m.findLivePhotoCards).not.toHaveBeenCalled();
  });
});
