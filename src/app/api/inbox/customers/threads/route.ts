// GET /api/inbox/customers/threads?phone=<E164>&email=<email>
//
// Returns a customer's recent homeowner_dm thread summaries for the
// authenticated tenant, for the village dashboard client-detail drawer. The
// village app BFF proxies here server-to-server (internal-signature auth).
// Read-only; never creates conversations.
//
// Thin wrapper over findCustomerThreads: see src/lib/inbox/customer-threads.ts.

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import { findCustomerThreads } from "@/lib/inbox/customer-threads";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const url = new URL(req.url);
  const phone = url.searchParams.get("phone");
  const email = url.searchParams.get("email");

  try {
    const result = await findCustomerThreads(auth.tenantId, { phone, email });
    return Response.json(result);
  } catch (err) {
    logger.error("inbox.customers.threads_failed", {
      err: String(err),
      tenantId: auth.tenantId,
    });
    // Failure-tolerant contract: callers treat an error as "no threads".
    return Response.json({ threads: [] }, { status: 200 });
  }
}
