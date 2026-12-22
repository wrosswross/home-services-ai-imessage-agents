// import_customer_spreadsheet - ingest a provider's customer spreadsheet
// (.xlsx/.csv) into the CRM. Two-step: confirmed=false returns a preview
// (nothing written); confirmed=true commits inside a transaction, tagging every
// created row with an import batch so it can be undone.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { logger } from "@/lib/logger";
import { convertRow, type ConvertedCustomer } from "@/lib/import/convert-row";
import { mapColumns } from "@/lib/import/map-columns";
import { MAX_BYTES, parseSpreadsheet } from "@/lib/import/parse-spreadsheet";
import * as providerData from "@/lib/provider/provider-data";
import {
  commitCustomerImport,
  type ImportCustomerPlan,
} from "@/lib/provider/public-write";

function formatMoney(cents: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

async function fetchSpreadsheetBytes(url: string): Promise<Buffer | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) return null;
    return buf;
  } catch {
    return null;
  }
}

// Classify each converted customer as create/merge against existing CRM rows,
// matching on normalized phone or lowercased email.
function classifyRows(
  customers: ConvertedCustomer[],
  existing: providerData.ImportDedupCustomer[],
): { plans: ImportCustomerPlan[]; created: number; merged: number } {
  const byPhone = new Map<string, string>();
  const byEmail = new Map<string, string>();
  for (const e of existing) {
    if (e.phone) byPhone.set(e.phone, e.id);
    if (e.email) byEmail.set(e.email.toLowerCase(), e.id);
  }

  const plans: ImportCustomerPlan[] = [];
  let created = 0;
  let merged = 0;

  for (const c of customers) {
    const matchId =
      (c.phone && byPhone.get(c.phone)) ||
      (c.email && byEmail.get(c.email.toLowerCase())) ||
      null;

    const base = {
      name: c.name,
      phone: c.phone,
      email: c.email,
      address: c.address,
      city: c.city,
      state: c.state,
      zip: c.zip,
      notes: c.notes,
      jobDateIso: c.lastJobDate ?? c.firstJobDate,
      revenueTotalCents: c.revenueTotalCents,
      revenueByServiceLine: c.revenueByServiceLine,
    };

    if (matchId) {
      plans.push({ ...base, action: "merge", existingCustomerId: matchId });
      merged += 1;
    } else {
      plans.push({ ...base, action: "create", existingCustomerId: null });
      created += 1;
    }
  }

  return { plans, created, merged };
}

function buildPreview(
  filename: string,
  created: number,
  merged: number,
  skipped: Array<{ reason: string }>,
  plans: ImportCustomerPlan[],
): string {
  const totalRevenue = plans.reduce((sum, p) => {
    const lineSum = p.revenueByServiceLine.reduce((s, r) => s + r.amountCents, 0);
    return sum + (p.revenueTotalCents || lineSum);
  }, 0);

  const serviceTotals = new Map<string, number>();
  for (const p of plans) {
    for (const line of p.revenueByServiceLine) {
      serviceTotals.set(line.serviceLineName, (serviceTotals.get(line.serviceLineName) ?? 0) + line.amountCents);
    }
  }

  const lines: string[] = [
    `Import preview for "${filename}":`,
    `  - ${created} new customer${created === 1 ? "" : "s"} to create`,
    `  - ${merged} to merge into existing customers`,
    `  - ${skipped.length} row${skipped.length === 1 ? "" : "s"} skipped`,
  ];

  if (skipped.length > 0) {
    const samples = skipped.slice(0, 5).map((s) => `    • ${s.reason}`);
    lines.push(...samples);
  }

  lines.push(`  - ${formatMoney(totalRevenue)} total revenue detected`);

  if (serviceTotals.size > 0) {
    lines.push("  - Revenue by service line:");
    for (const [name, cents] of serviceTotals) {
      lines.push(`    • ${name}: ${formatMoney(cents)}`);
    }
  }

  lines.push(
    "",
    "Nothing has been imported yet. Confirm with the provider, then call this tool again " +
    "with confirmed=true to commit. Imported history flows into analytics as completed jobs, " +
    "and the whole import can be undone later with undo_import.",
  );

  return lines.join("\n");
}

export const importCustomerSpreadsheet = createTool({
  name: "import_customer_spreadsheet",
  description:
    "Import a provider's customer list from an uploaded spreadsheet (.xlsx or .csv): creates/merges " +
    "customers and records past revenue as completed jobs for analytics. ALWAYS call with " +
    "confirmed=false first to show a preview (nothing is written), then only call with confirmed=true " +
    "after the provider confirms. Every imported row is tagged so the import can be undone.",
  parameters: z.object({
    attachmentUrl: z.string().url().describe(
      "URL from a [document: <url> (<mime>)] marker for the uploaded .xlsx or .csv file.",
    ),
    confirmed: z
      .boolean()
      .optional()
      .default(false)
      .describe("Set true ONLY after the provider confirms the preview. Defaults to false (preview only)."),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const { attachmentUrl, confirmed } = input;

    const bytes = await fetchSpreadsheetBytes(attachmentUrl);
    if (!bytes) {
      return "I couldn't download that file, or it's larger than 25 MB. Can you re-upload the spreadsheet?";
    }

    const filename = fileLabel(attachmentUrl);
    const parsed = parseSpreadsheet(bytes, attachmentUrl);
    if (!parsed.ok) {
      logger.warn("import_customer_spreadsheet.parse_failed", {
        tenantId: ctx.tenantId,
        filename,
        error: parsed.error,
        byteLength: bytes.length,
        magic: bytes.subarray(0, 4).toString("hex"),
      });
      return parsed.error;
    }

    logger.info("import_customer_spreadsheet.headers", {
      tenantId: ctx.tenantId,
      filename,
      headers: parsed.data.headers,
      rowCount: parsed.data.rows.length,
    });

    const mapping = await mapColumns(ctx, parsed.data.headers, parsed.data.rows.slice(0, 5));
    if (!mapping) {
      logger.warn("import_customer_spreadsheet.map_failed", {
        tenantId: ctx.tenantId,
        filename,
        headers: parsed.data.headers,
      });
      return "I couldn't figure out the columns in that spreadsheet. Can you tell me which columns hold the customer name, phone, and any revenue.";
    }

    const converted: ConvertedCustomer[] = [];
    const skipped: Array<{ reason: string }> = [];
    for (const row of parsed.data.rows) {
      const result = convertRow(row, mapping);
      if (result.ok) converted.push(result.customer);
      else skipped.push({ reason: result.reason });
    }

    if (converted.length === 0) {
      return `I read ${parsed.data.rows.length} rows but couldn't extract any usable customers (need at least a name plus a phone or email). Double-check the file.`;
    }

    const existing = await providerData.listImportDedupCustomers(ctx.tenantId);
    const { plans, created, merged } = classifyRows(converted, existing);

    if (!confirmed) {
      return buildPreview(filename, created, merged, skipped, plans);
    }

    try {
      const result = await commitCustomerImport({
        tenantId: ctx.tenantId,
        filename,
        customers: plans,
      });
      return (
        `Done. Imported ${result.customersCreated} new customer(s), merged ${result.customersMerged}, ` +
        `and recorded ${result.bookingsCreated} past job(s) into your analytics. ` +
        `You can undo this anytime by asking me to undo the import.`
      );
    } catch (err) {
      logger.error("import_customer_spreadsheet.commit_failed", {
        tenantId: ctx.tenantId,
        error: err instanceof Error ? err.message : String(err),
      });
      return "Something went wrong while importing and I rolled it back, so nothing was saved. Please try again.";
    }
  },
});

// Best-effort human filename from a signed URL (strips query + path).
function fileLabel(url: string): string {
  try {
    const path = new URL(url).pathname;
    const last = path.split("/").pop() ?? "spreadsheet";
    return decodeURIComponent(last) || "spreadsheet";
  } catch {
    return "spreadsheet";
  }
}
