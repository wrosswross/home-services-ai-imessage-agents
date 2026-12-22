// Imported records stay silent. Lists every comms module that
// sends to a customer about a booking, invoice or plan, and fails when one
// neither checks isImportedRecord() nor has a written reason it can't reach
// an imported record.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: vi.fn() }, prismaDirect: { $transaction: vi.fn() } }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { isImportedRecord } from "@/lib/import/is-imported-record";
import { prisma, prismaDirect } from "@/lib/prisma";
import { reserveReviewAsk } from "@/lib/provider/review-request-cadence";

const ROOT = path.resolve(__dirname, "../../../..");

/** Senders that check the guard themselves. */
const GUARDED = [
  "src/inngest/functions/job-status-side-effects.ts",
  "src/inngest/functions/payment-reminder.ts",
  "src/lib/provider/review-request-cadence.ts",
];

/** Modules the scan finds that can't send about an imported record, and why. */
const EXEMPT: Record<string, string> = {
  "src/inngest/functions/agreement-visit-reminder.ts":
    "Relay with no record id; its only producer, village produceAgreementVisitReminders, checks the booking.",
  "src/inngest/functions/deferred-review-request.ts": "Sends through sendReviewRequest, gated by reserveReviewAsk (review-request-cadence.ts).",
  "src/lib/provider/send-review-request.ts": "Every send passes reserveReviewAsk (review-request-cadence.ts), which refuses imported jobs.",
  "src/inngest/functions/invoice-paid-receipt.ts":
    "Runs only on comms/invoice.paid, which an import never emits; a real later payment on an imported open invoice should get its receipt.",
  "src/inngest/functions/process-outbound-queue.ts": "Drains messages already composed and gated by their senders.",
  "src/lib/inbox/send-document.ts": "The owner's own by-hand send (allowed for open imported invoices); payment-reminder stops the follow-up nags.",
  "src/lib/inbox/receipt-delivery-resend.ts": "The owner's own by-hand resend.",
  "src/lib/provider/public-write.ts": "Writes rows; sends nothing.",
  "src/lib/provider/customer-communication-policy.ts": "Policy lookup; sends nothing.",
  "src/lib/provider/detect-review-reply.ts": "Reads customer replies; sends nothing.",
  "src/lib/inbox/task-detail.ts": "Owner task view; sends nothing to customers.",
  "src/lib/inbox/task-lifecycle.ts": "Owner task state; sends nothing to customers.",
  "src/lib/inbox/undelivered-charge-receipt.ts":
    "Opens an owner Needs You item when an autopay receipt reached nobody; sends nothing to customers.",
};

const SCAN_DIRS = ["src/inngest/functions", "src/lib/provider", "src/lib/inbox", "src/lib/service-agreements"];
const SENDS = /deliverCustomerSms|sendOutboundEmail|sendReviewRequest|Receipt\(|sendDocument|deliverDocument/;
const ABOUT_A_RECORD = /bookingId|invoiceId|booking_id|invoice_id|agreement/i;

const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8");

describe("imported-record silence guard: sender list", () => {
  it.each(GUARDED)("%s checks isImportedRecord()", (rel) => {
    expect(read(rel)).toMatch(/isImportedRecord\(/);
  });

  it("every customer sender found is guarded or exempt with a reason", () => {
    const found: string[] = [];
    for (const dir of SCAN_DIRS) {
      let names: string[] = [];
      try {
        names = readdirSync(path.join(ROOT, dir));
      } catch {
        continue;
      }
      for (const name of names.filter((n) => n.endsWith(".ts"))) {
        const rel = `${dir}/${name}`;
        const src = read(rel);
        if (SENDS.test(src) && ABOUT_A_RECORD.test(src)) found.push(rel);
      }
    }
    const unlisted = found.filter((f) => !GUARDED.includes(f) && !(f in EXEMPT));
    expect(unlisted, "New sender: call isImportedRecord() or add it to EXEMPT with a reason").toEqual([]);
    for (const reason of Object.values(EXEMPT)) expect(reason.length).toBeGreaterThan(20);
  });
});

describe("isImportedRecord", () => {
  it("is true for source import or an import batch tag", () => {
    expect(isImportedRecord({ source: "import" })).toBe(true);
    expect(isImportedRecord({ source: "manual", importBatchId: "b1" })).toBe(true);
    expect(isImportedRecord({ source: "manual", importBatchId: null })).toBe(false);
    expect(isImportedRecord(null)).toBe(false);
  });
});

describe("review asks", () => {
  it("refuses an imported job before taking any lock or writing a request", async () => {
    const block = await reserveReviewAsk({
      identity: { customerId: "c1", phone: "+14045550100", email: null, imported: true },
      reservation: {
        id: "r1", tenantId: "t1", subjectKey: "booking:b1", bookingId: "b1", phone: "+14045550100",
        token: "tok", status: "waiting", now: new Date(), expiresAt: new Date(),
      },
    });
    expect(block).toEqual({ kind: "imported_record" });
    expect(prismaDirect.$transaction).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});
