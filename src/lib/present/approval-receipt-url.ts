// Public customer receipt URL. Always the production Village host so a
// forwarded SMS keeps a stable link even when comms APP_URL is a preview.

export const APPROVAL_RECEIPT_PUBLIC_ORIGIN = "https://village.example.com";

export function buildApprovalReceiptUrl(token: string): string {
  return `${APPROVAL_RECEIPT_PUBLIC_ORIGIN}/p/${token}`;
}
