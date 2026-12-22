// POST /api/inbox/approval-receipt
//
// Signed Village→comms hop after a Present session is accepted. Comms re-reads
// public.* and delivers the customer receipt. Does not write public.*.

import { handleApprovalReceiptRequest } from "@/lib/inbox/handle-approval-receipt";

export const runtime = "nodejs";

export async function POST(req: Request) {
  return handleApprovalReceiptRequest(req);
}
