// The silence guard for imported records. Imported customers,
// history bookings, invoices and plans must never trigger a text, email,
// review request, reminder, automatic send, autopay charge or overdue nag.
// Every sender that acts on one of those rows checks it here; the sender-list
// test in src/__tests__/import/silence-guard.test.ts fails if one does not.
// The messaging side has the same helper for its senders.

export type ImportProvenance = {
  source?: string | null;
  importBatchId?: string | null;
};

/** True when a row came in through an import (source or batch tag). */
export function isImportedRecord(row: ImportProvenance | null | undefined): boolean {
  if (!row) return false;
  return row.source === "import" || (row.importBatchId != null && row.importBatchId !== "");
}
