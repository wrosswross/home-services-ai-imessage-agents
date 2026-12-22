// The records client against Village's recorded responses.
// Fixtures are copied verbatim from village src/__tests__/internal-comms/fixtures.
import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

const envMock = vi.hoisted(() => ({ COMMS_INTERNAL_SECRET: "s".repeat(32) as string | undefined }));
vi.mock("@/lib/env", () => ({ env: envMock }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/village/owner-base-url", () => ({ villageOwnerBaseUrl: () => "https://v.test" }));

import {
  createJob,
  deleteExpense,
  patchExpense,
  patchQuote,
  removeJobPhotos,
  upsertQuote,
  withdrawQuote,
  getPaymentNote,
  setPaymentNote,
  getJobVisibility,
  patchInvoice,
  readCandidates,
  readExistingJob,
  readIssues,
  recordInvoicePayment,
  recordsIdempotencyKey,
  repairJobVisibility,
  resolveCustomer,
  updateJob,
  upsertInvoice,
  voidInvoice,
} from "@/lib/village/records-client";

const TENANT = "11111111-1111-4111-8111-111111111111";

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(path.join(__dirname, "fixtures", "records", name), "utf8"),
  ) as Record<string, unknown>;
}

function reply(status: number, json: unknown, headers: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => json,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
  };
}

function stubFetch(status: number, json: unknown, headers?: Record<string, string>) {
  const fetchMock = vi.fn().mockResolvedValue(reply(status, json, headers));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  envMock.COMMS_INTERNAL_SECRET = "s".repeat(32);
});

describe("records client: transport", () => {
  it("signs with the tenant header scheme and sends the Idempotency-Key", async () => {
    const fetchMock = stubFetch(201, fixture("jobs.create.201.json"));
    await createJob(TENANT, { customerName: "Georgia", scheduledAt: "2026-11-11T10:00:00.000Z" }, "key-1");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(url).toBe("https://v.test/api/internal/comms/jobs");
    expect(init.method).toBe("POST");
    expect(headers["x-village-tenant-id"]).toBe(TENANT);
    expect(headers["x-village-internal-signature"]).toMatch(/^[0-9a-f]{64}$/);
    expect(headers["idempotency-key"]).toBe("key-1");
  });

  it("never reports a save when the reply lacks contractVersion 1", async () => {
    stubFetch(201, { ok: true, bookingId: "b1" });
    const out = await createJob(TENANT, { customerName: "G", scheduledAt: "2026-11-11T10:00:00.000Z" }, "k");
    expect(out).toMatchObject({ ok: false, code: "bad_reply" });
  });

  it("never reports a save when a 2xx is missing the record", async () => {
    stubFetch(201, { contractVersion: 1, ok: true });
    const out = await createJob(TENANT, { customerName: "G", scheduledAt: "2026-11-11T10:00:00.000Z" }, "k");
    expect(out).toMatchObject({ ok: false, code: "bad_reply" });
  });

  it("fails closed without the shared secret", async () => {
    envMock.COMMS_INTERNAL_SECRET = undefined;
    const fetchMock = stubFetch(200, {});
    const out = await getJobVisibility(TENANT, "b1");
    expect(out).toMatchObject({ ok: false, code: "not_configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports an unreachable Village", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNRESET")));
    expect(await getJobVisibility(TENANT, "b1")).toMatchObject({ ok: false, code: "unreachable" });
  });

  it("marks a replayed result", async () => {
    stubFetch(201, fixture("jobs.create.201.json"), { "idempotent-replay": "true" });
    const out = await createJob(TENANT, { customerName: "G", scheduledAt: "2026-11-11T10:00:00.000Z" }, "k");
    expect(out).toMatchObject({ ok: true, replayed: true });
  });
});

describe("records client: recorded responses", () => {
  it("customers/resolve match and candidates", async () => {
    stubFetch(200, fixture("customers.resolve.200-match.json"));
    const match = await resolveCustomer({ tenantId: TENANT, name: "Ms. Turley" });
    expect(match).toMatchObject({ ok: true, resolution: { result: "match" } });

    stubFetch(200, fixture("customers.resolve.200-candidates.json"));
    const candidates = await resolveCustomer({ tenantId: TENANT, name: "Georgia" });
    expect(candidates.ok && candidates.resolution.result).toBe("candidates");
  });

  it("jobs create 201", async () => {
    stubFetch(201, fixture("jobs.create.201.json"));
    const out = await createJob(TENANT, { customerName: "G", scheduledAt: "2026-11-11T10:00:00.000Z" }, "k");
    expect(out).toMatchObject({
      ok: true,
      job: { calendarVisible: true, serviceName: "Moving Help", jobDayIds: [expect.any(String)] },
    });
  });

  it("jobs create 422 carries the A5 questions", async () => {
    stubFetch(422, fixture("jobs.create.422-needs-confirmation.json"));
    const out = await createJob(TENANT, { customerName: "G", scheduledAt: "2026-11-11T22:00:00.000Z" }, "k");
    expect(out).toMatchObject({ ok: false, status: 422, code: "needs_confirmation" });
    if (!out.ok) expect(readIssues(out.body).map((i) => i.code)).toEqual(["night"]);
  });

  it("jobs create 409 carries the existing job", async () => {
    stubFetch(409, fixture("jobs.create.409-possible-duplicate.json"));
    const out = await createJob(TENANT, { customerName: "G", scheduledAt: "2026-11-11T10:00:00.000Z" }, "k");
    expect(out).toMatchObject({ ok: false, code: "possible_duplicate" });
    if (!out.ok) expect(readExistingJob(out.body)).toMatchObject({ customerName: "Georgia Whitfield" });
  });

  it("jobs update, get, repair", async () => {
    stubFetch(200, fixture("jobs.update.200.json"));
    const moved = await updateJob(TENANT, "b1", { scheduledAt: "2026-11-18T11:00:00.000Z" }, "k");
    expect(moved).toMatchObject({ ok: true, job: { changed: ["scheduledAt"] } });
    const [url, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://v.test/api/internal/comms/jobs/b1");
    expect(init.method).toBe("PATCH");

    stubFetch(200, fixture("jobs.get.200-no-job-day.json"));
    const seen = await getJobVisibility(TENANT, "b1");
    expect(seen).toMatchObject({ ok: true, job: { calendarVisible: false, reason: "no_job_day" } });

    stubFetch(200, fixture("jobs.repair.200.json"));
    expect(await repairJobVisibility(TENANT, "b1")).toMatchObject({ ok: true, job: { repaired: true } });
  });

  it("invoice upsert created, updated and needs_choice", async () => {
    stubFetch(201, fixture("invoices.upsert.201-created.json"));
    const created = await upsertInvoice(TENANT, { customerName: "G", lineItems: [] }, "k");
    expect(created).toMatchObject({ ok: true, action: "created" });
    if (created.ok) expect(created.invoice.invoiceNumber).toMatch(/^VLG-/);

    stubFetch(200, fixture("invoices.upsert.200-updated.json"));
    expect(await upsertInvoice(TENANT, { customerName: "G", lineItems: [] }, "k")).toMatchObject({
      ok: true,
      action: "updated",
    });

    stubFetch(409, fixture("invoices.upsert.409-needs-choice.json"));
    const asked = await upsertInvoice(TENANT, { customerName: "G", lineItems: [] }, "k");
    expect(asked).toMatchObject({ ok: false, code: "needs_choice" });
    if (!asked.ok) expect(readCandidates(asked.body)[0]).toMatchObject({ invoiceNumber: "VLG-0031" });
  });

  it("invoice patch, void, mark-paid", async () => {
    stubFetch(200, fixture("invoices.update.200.json"));
    expect(await patchInvoice(TENANT, "i1", { tipCents: 2000 }, "k")).toMatchObject({
      ok: true,
      changed: ["lineItems", "tipCents"],
    });

    stubFetch(200, fixture("invoices.void.200.json"));
    expect(await voidInvoice(TENANT, "i1", "dup", "k")).toMatchObject({
      ok: true,
      voided: true,
      invoice: { status: "cancelled" },
    });

    stubFetch(200, fixture("invoices.mark-paid.200.json"));
    expect(
      await recordInvoicePayment(TENANT, { invoiceId: "i1", tipCents: 6000, recordOnDraft: true }, "k"),
    ).toMatchObject({ ok: true, invoice: { status: "paid", tipCents: 6000 } });
  });

  it("payment note get and set", async () => {
    stubFetch(200, fixture("payment-note.200.json"));
    expect(await getPaymentNote(TENANT)).toMatchObject({ ok: true, note: "Venmo @tobin", cardPaymentsReady: false });
    stubFetch(200, fixture("payment-note.200.json"));
    expect(await setPaymentNote(TENANT, "Venmo @tobin", "k")).toMatchObject({ ok: true, note: "Venmo @tobin" });
  });
});

describe("records client: corrections (quotes, expenses, job photos)", () => {
  it("quote upsert created and updated", async () => {
    stubFetch(201, fixture("quotes.upsert.201-created.json"));
    const made = await upsertQuote(TENANT, { customerName: "Mike Lee", lineItems: [{ name: "Gutters", unitPriceCents: 30000 }] }, "k");
    expect(made.ok && made.action).toBe("created");
    expect(made.ok && made.quote.token).toBeTruthy();
    stubFetch(200, fixture("quotes.upsert.200-updated.json"));
    const fixed = await upsertQuote(TENANT, { customerName: "Mike Lee", lineItems: [{ name: "Gutters", unitPriceCents: 35000 }] }, "k");
    expect(fixed.ok && fixed.action).toBe("updated");
  });

  it("quote patch and withdraw", async () => {
    const fetchMock = stubFetch(200, fixture("quotes.update.200.json"));
    const patched = await patchQuote(TENANT, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", { notes: "x" }, "k");
    expect(patched.ok).toBe(true);
    expect(patched.ok && patched.changed.length).toBeGreaterThan(0);
    expect(fetchMock.mock.calls[0]![1].method).toBe("PATCH");
    stubFetch(200, fixture("quotes.withdraw.200.json"));
    const gone = await withdrawQuote(TENANT, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "wrong customer", "k");
    expect(gone.ok && gone.withdrawn).toBe(true);
    expect(gone.ok && gone.quote.status).toBe("withdrawn");
  });

  it("expense patch and delete", async () => {
    stubFetch(200, fixture("expenses.update.200.json"));
    const fixed = await patchExpense(TENANT, "e", { amountCents: 4200 }, "k");
    expect(fixed.ok && fixed.expense.id).toBeTruthy();
    const fetchMock = stubFetch(200, fixture("expenses.delete.200.json"));
    const gone = await deleteExpense(TENANT, "e", "k");
    expect(gone.ok).toBe(true);
    expect(fetchMock.mock.calls[0]![1].method).toBe("DELETE");
  });

  it("job photos remove", async () => {
    stubFetch(200, fixture("job-photos.remove.200.json"));
    const res = await removeJobPhotos(TENANT, "p", "k");
    expect(res.ok && res.removed).toBe(true);
  });
});

describe("recordsIdempotencyKey", () => {
  const now = new Date("2026-11-11T15:00:00.000Z");

  it("is stable for the same request in the same window", () => {
    const a = recordsIdempotencyKey("jobs.create", { c: "conv", name: "Georgia" }, now);
    const b = recordsIdempotencyKey("jobs.create", { c: "conv", name: "Georgia" }, new Date(now.getTime() + 60_000));
    expect(a).toBe(b);
    expect(a.length).toBeLessThanOrEqual(100);
  });

  it("differs for a different request", () => {
    expect(recordsIdempotencyKey("jobs.create", { name: "Georgia" }, now)).not.toBe(
      recordsIdempotencyKey("jobs.create", { name: "Mark" }, now),
    );
  });
});
