// The silence guard for imported records. Imported customers,
// history bookings, invoices and plans must never trigger a text, email,
// review request, reminder, send, autopay charge or overdue nag. Every sender
// that acts on one of those rows checks it here; the sender-list test in
// src/__tests__/lib/import/silence-guard.test.ts fails if one does not.

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

export type ImportProvenance = {
  source?: string | null;
  importBatchId?: string | null;
};

/** True when a row came in through an import (source or batch tag). */
export function isImportedRecord(row: ImportProvenance | null | undefined): boolean {
  if (!row) return false;
  return row.source === "import" || (row.importBatchId != null && row.importBatchId !== "");
}

type ProvenanceRow = { source: string | null; import_batch_id: string | null };

const toProvenance = (row: ProvenanceRow | undefined): ImportProvenance | null =>
  row ? { source: row.source, importBatchId: row.import_batch_id } : null;

/** Import provenance of one booking (public.bookings), tenant-scoped. */
export async function loadBookingProvenance(tenantId: string, bookingId: string): Promise<ImportProvenance | null> {
  const rows = await prisma.$queryRaw<ProvenanceRow[]>(Prisma.sql`
    SELECT source::text AS source, import_batch_id::text AS import_batch_id
    FROM public.bookings
    WHERE id = ${bookingId}::uuid AND provider_profile_id = ${tenantId}::uuid
    LIMIT 1
  `);
  return toProvenance(rows[0]);
}

/**
 * Import provenance of one invoice (public.invoices), tenant-scoped. Needs
 * village's migration adding invoices.source and import_batch_id.
 */
export async function loadInvoiceProvenance(tenantId: string, invoiceId: string): Promise<ImportProvenance | null> {
  const rows = await prisma.$queryRaw<ProvenanceRow[]>(Prisma.sql`
    SELECT source::text AS source, import_batch_id::text AS import_batch_id
    FROM public.invoices
    WHERE id = ${invoiceId}::uuid AND provider_profile_id = ${tenantId}::uuid
    LIMIT 1
  `);
  return toProvenance(rows[0]);
}
