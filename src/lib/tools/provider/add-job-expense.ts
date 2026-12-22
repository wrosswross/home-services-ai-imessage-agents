// add_job_expense - logs an expense for the provider.
// When a receipt photo or PDF URL is provided, fetches bytes once for Sonnet
// OCR, then uploads the same buffer to Village's private Supabase `receipts`
// bucket. job_expenses.receipt_url stores the storage PATH (not a Blooio URL).

import crypto from "node:crypto";

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { callClaude, CLAUDE_MAIN_AGENT } from "@/lib/claude";
import { requireCtx } from "@/lib/context";
import {
  receiptFileNameFromUrl,
  receiptStoragePath,
  uploadReceipt,
} from "@/lib/expenses/receipt-storage";
import { logger } from "@/lib/logger";
import { bookingIdentifiersForCustomer } from "@/lib/provider/customer-booking-identifiers";
import * as providerData from "@/lib/provider/provider-data";
import * as publicWrite from "@/lib/provider/public-write";
import type { AddJobExpenseInput } from "@/lib/provider/public-write";
import {
  fetchAttachmentContentBlock,
  type AttachmentContentBlock,
} from "@/lib/tools/provider/attachment-content-block";
import { formatToolFailed, formatToolOk } from "@/lib/tools/shared/format-tool-result";

const EXPENSE_CATEGORIES = [
  "materials", "equipment", "transport", "supplies", "crew", "other",
] as const;

const RECEIPT_SYSTEM = `You are parsing a receipt image for a home services provider's expense log. Return JSON only - no markdown, no explanation.

Extract:
- "amountCents": the receipt total in cents as an integer (e.g. $45.99 → 4599). Use the grand total, not subtotals.
- "name": merchant name or a short description of what was purchased, max 80 characters.
- "category": one of: materials | equipment | transport | supplies | crew | other.
  Heuristics: hardware/home improvement stores → materials or supplies; fuel/parking → transport; tool rental → equipment; staffing → crew.
- "notes": useful detail from the receipt such as store location, item list summary, or date. Max 200 characters.

If a field cannot be determined from the image, set it to null.
Return ONLY valid JSON: {"amountCents":null,"name":null,"category":null,"notes":null}`;

type ParsedReceipt = {
  amountCents: number | null;
  name: string | null;
  category: string | null;
  notes: string | null;
};

async function parseReceiptBlock(
  block: AttachmentContentBlock,
  receiptUrl: string,
  ctx: ReturnType<typeof requireCtx>,
): Promise<ParsedReceipt> {
  try {
    const result = await callClaude({
      model: CLAUDE_MAIN_AGENT,
      system: RECEIPT_SYSTEM,
      messages: [{
        role: "user",
        content: [
          block,
          { type: "text", text: "Parse this receipt." },
        ] as never,
      }],
      ctx,
      purpose: "classifier",
      maxTokens: 256,
    });

    const raw = (result.content ?? "{}").trim()
      .replace(/^```(?:json)?\n?/, "")
      .replace(/\n?```$/, "");
    return JSON.parse(raw) as ParsedReceipt;
  } catch (err) {
    logger.warn("add_job_expense.receipt_parse_failed", { url: receiptUrl, err: String(err) });
    return { amountCents: null, name: null, category: null, notes: null };
  }
}

export const addJobExpense = createTool({
  name: "add_job_expense",
  description:
    "Log an expense for the provider. " +
    "When the provider sends a receipt photo or PDF, pass the [image: <url>] or " +
    "[document: <url> (<mime>)] URL as receiptUrl - the amount and merchant are read " +
    "from it automatically, and the file is stored in Village's private receipts bucket. " +
    "Explicit amountDollars and name always win over OCR values. " +
    "At least one of amountDollars or receiptUrl must be provided.",
  parameters: z.object({
    amountDollars: z.number().positive().optional().describe(
      "Amount in DOLLARS as a decimal, e.g. $45.99 → 45.99. Do NOT pass cents. " +
      "Optional when receiptUrl is provided.",
    ),
    name: z.string().optional().describe(
      "What was purchased or the merchant name. Optional when receiptUrl is provided.",
    ),
    category: z.enum(EXPENSE_CATEGORIES).optional().describe(
      "Expense category. Inferred from receipt if omitted.",
    ),
    bookingIdentifier: z.string().optional().describe(
      "Customer name, booking ID, or 'today'/'current job' to attach to a booking. Omit for unattached.",
    ),
    notes: z.string().optional(),
    receiptUrl: z.string().url().optional().describe(
      "URL from a [image: <url>] or [document: <url> (<mime>)] marker when the " +
      "provider sends a receipt photo or PDF.",
    ),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const { amountDollars, name, category, bookingIdentifier, notes, receiptUrl } = input;

    if (amountDollars === undefined && !receiptUrl) {
      return "I need either an amount or a receipt photo to log this expense.";
    }

    // OCR the receipt if needed. Fetch once so the same bytes can be uploaded
    // to the private receipts bucket (never persist the Blooio HTTPS URL).
    let parsed: ParsedReceipt = { amountCents: null, name: null, category: null, notes: null };
    let fromOcr = false;
    let receiptBlock: AttachmentContentBlock | null = null;

    if (receiptUrl) {
      receiptBlock = await fetchAttachmentContentBlock(receiptUrl);
      if (!receiptBlock) {
        logger.warn("add_job_expense.receipt_fetch_failed", { url: receiptUrl });
      } else if (amountDollars === undefined || !name || !category) {
        parsed = await parseReceiptBlock(receiptBlock, receiptUrl, ctx);
        fromOcr = true;
      }
    }

    // Resolve final values: explicit params win over OCR.
    const resolvedAmountCents = amountDollars !== undefined
      ? Math.round(amountDollars * 100)
      : parsed.amountCents;

    if (!resolvedAmountCents) {
      return "Couldn't read the total from that receipt. What was the amount?";
    }

    const resolvedName = name ?? parsed.name ?? "Expense";
    const resolvedCategory = (category ?? parsed.category ?? "other") as AddJobExpenseInput["category"];
    const resolvedNotes = notes ?? parsed.notes ?? null;

    // Resolve bookingId.
    let bookingId: string | null = null;
    if (bookingIdentifier) {
      const lower = bookingIdentifier.toLowerCase();
      if (lower === "today" || lower === "current" || lower === "current job" || lower === "this job") {
        // Tenant-wide "next job" lookup is correct here: the provider means
        // whatever job they're on right now, not a specific customer's job.
        const next = await providerData.getNextActiveBooking(ctx.tenantId);
        bookingId = next?.id ?? null;
      } else if (/^[0-9a-f-]{36}$/.test(bookingIdentifier)) {
        bookingId = bookingIdentifier;
      } else {
        // Try to look up by customer name. The "next active booking" lookup MUST
        // be scoped to this specific customer - using the tenant-wide lookup here
        // previously caused silent misattribution (e.g. "put this on Karen's job"
        // could attach the expense to a different customer's booking).
        const customers = await providerData.lookupCustomer(ctx.tenantId, { name: bookingIdentifier });
        if (customers.length > 1) {
          const names = customers
            .map((c) => [c.firstName, c.lastName].filter(Boolean).join(" ") || "an unnamed customer")
            .join(", ");
          return `I found more than one customer matching "${bookingIdentifier}" (${names}). Which one is this expense for?`;
        }
        if (customers.length === 1) {
          const customer = customers[0]!;
          const next = await providerData.getNextActiveBookingForCustomer(
            ctx.tenantId,
            bookingIdentifiersForCustomer(customer),
          );
          if (!next) {
            const displayName =
              [customer.firstName, customer.lastName].filter(Boolean).join(" ") || bookingIdentifier;
            return `${displayName} has no upcoming or in-progress job to attach this to. Log it as overhead, or tell me which job.`;
          }
          bookingId = next.id;
        }
        // Zero matches: leave bookingId null. The expense logs unattached, same
        // as before - the provider can attach it manually later if needed.
      }
    }

    const formattedAmount = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
    }).format(resolvedAmountCents / 100);

    // Pre-generate expense id so the storage path matches Village:
    // `{providerProfileId}/{expenseId}/{fileName}`.
    const expenseId = crypto.randomUUID();
    let storedReceiptPath: string | null = null;
    let storedReceiptFileName: string | null = null;

    if (receiptBlock && receiptUrl) {
      const mimeType = receiptBlock.source.media_type;
      const fileName = receiptFileNameFromUrl(receiptUrl, mimeType);
      const path = await uploadReceipt({
        providerProfileId: ctx.tenantId,
        expenseId,
        fileName,
        mimeType,
        base64: receiptBlock.source.data,
      });
      if (path) {
        storedReceiptPath = path;
        storedReceiptFileName = fileName;
      } else {
        // Non-fatal: expense still saves; dashboard just won't have a receipt.
        logger.warn("add_job_expense.receipt_upload_skipped", {
          tenantId: ctx.tenantId,
          expenseId,
          expectedPath: receiptStoragePath(ctx.tenantId, expenseId, fileName),
        });
      }
    }

    try {
      await publicWrite.addJobExpense({
        id: expenseId,
        tenantId: ctx.tenantId,
        bookingId,
        name: resolvedName,
        amountCents: resolvedAmountCents,
        category: resolvedCategory,
        notes: resolvedNotes,
        receiptUrl: storedReceiptPath,
        receiptFileName: storedReceiptFileName,
        expenseDate: new Date().toISOString().slice(0, 10),
      });
    } catch (err) {
      logger.error("add_job_expense.write_failed", { err: String(err), tenantId: ctx.tenantId });
      return formatToolFailed(
        `could not save the expense (${formattedAmount}, ${resolvedName}). The write did not go through. Tell the provider it was not logged and offer to retry.`,
      );
    }

    const bookingNote = bookingId ? " (attached to booking)" : "";
    const ocrNote = fromOcr && (amountDollars === undefined || !name)
      ? "\n(read from receipt - reply with a correction if anything looks off)"
      : "";

    return formatToolOk(`Expense logged: ${resolvedName} - ${formattedAmount}${bookingNote}${ocrNote}`);
  },
});
