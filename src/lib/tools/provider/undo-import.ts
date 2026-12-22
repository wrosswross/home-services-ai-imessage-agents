// undo_import - reverse the provider's most recent customer-spreadsheet import
// (or a specific batch). Two-step: confirmed=false previews what would be
// deleted; confirmed=true deletes batch-tagged rows, keeping any booking that
// has since gained real activity (invoices/expenses/reviews).

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { logger } from "@/lib/logger";
import * as providerData from "@/lib/provider/provider-data";
import { undoImport as undoImportWrite } from "@/lib/provider/public-write";

async function resolveBatch(
  tenantId: string,
  importBatchId: string | undefined,
): Promise<{ id: string; filename: string } | null> {
  if (importBatchId) {
    const stats = await providerData.getImportBatchRowStats(tenantId, importBatchId);
    if (stats.customers === 0 && stats.bookings === 0) return null;
    return { id: importBatchId, filename: "that import" };
  }
  const recent = await providerData.getMostRecentImportBatch(tenantId);
  return recent ? { id: recent.id, filename: recent.filename } : null;
}

export const undoImport = createTool({
  name: "undo_import",
  description:
    "Undo a customer-spreadsheet import, deleting the customers and past-job records it created. " +
    "Defaults to the most recent import. ALWAYS call with confirmed=false first to preview what will " +
    "be removed, then confirmed=true after the provider confirms. Jobs that have since gained invoices, " +
    "expenses, or reviews are kept.",
  parameters: z.object({
    importBatchId: z.string().uuid().optional().describe(
      "Specific import batch to undo. Omit to undo the most recent import.",
    ),
    confirmed: z
      .boolean()
      .optional()
      .default(false)
      .describe("Set true ONLY after the provider confirms. Defaults to false (preview only)."),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const { importBatchId, confirmed } = input;

    const batch = await resolveBatch(ctx.tenantId, importBatchId);
    if (!batch) {
      return "I couldn't find an import to undo.";
    }

    if (!confirmed) {
      const stats = await providerData.getImportBatchRowStats(ctx.tenantId, batch.id);
      return (
        `This will remove ${stats.customers} imported customer(s) and ${stats.bookings} imported job(s) ` +
        `from "${batch.filename}". Jobs that have since gained invoices, expenses, or reviews will be kept. ` +
        `Confirm and I'll undo it.`
      );
    }

    try {
      const result = await undoImportWrite(ctx.tenantId, batch.id);
      const kept = result.bookingsKept + result.customersKept;
      const keptNote = kept > 0
        ? ` Kept ${result.customersKept} customer(s) and ${result.bookingsKept} job(s) that had activity since the import.`
        : "";
      return (
        `Undone. Removed ${result.customersDeleted} customer(s) and ${result.bookingsDeleted} job(s).${keptNote}`
      );
    } catch (err) {
      logger.error("undo_import.failed", {
        tenantId: ctx.tenantId,
        error: err instanceof Error ? err.message : String(err),
      });
      return "Something went wrong undoing the import and I rolled it back, so nothing changed. Please try again.";
    }
  },
});
