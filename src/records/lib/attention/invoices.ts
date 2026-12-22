/** Invoice statuses that can still need provider action. */
export const UNRESOLVED_INVOICE_STATUSES = ["draft", "sent", "viewed", "overdue"] as const;

export type UnresolvedInvoiceStatus = (typeof UNRESOLVED_INVOICE_STATUSES)[number];

export function isUnresolvedInvoiceStatus(status: string): boolean {
  return (UNRESOLVED_INVOICE_STATUSES as readonly string[]).includes(status);
}
