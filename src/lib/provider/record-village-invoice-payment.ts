import { env } from "@/lib/env";
import { buildInternalSignatureHeaders } from "@/lib/inbox/internal-signature";
import { villageOwnerBaseUrl } from "@/lib/village/owner-base-url";

export type RecordVillageInvoicePaymentResult =
  | { ok: true }
  | {
      ok: false;
      status: number;
      code?: "not_found" | "unsupported" | "invalid";
      error: string;
    };

/** Request a public.* payment transition from the Village schema owner. */
export async function recordVillageInvoicePayment(input: {
  tenantId: string;
  invoiceId: string;
  allowPreparedReceipt?: boolean;
}): Promise<RecordVillageInvoicePaymentResult> {
  const secret = env.COMMS_INTERNAL_SECRET?.trim();
  const rawBase = villageOwnerBaseUrl();
  if (!secret || secret.length < 32) {
    return {
      ok: false,
      status: 503,
      error: "Village payment API is not configured",
    };
  }

  let response: Response;
  try {
    response = await fetch(
      `${rawBase}/api/internal/comms/invoices/mark-paid`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...buildInternalSignatureHeaders(secret, input.tenantId),
        },
        body: JSON.stringify({
          invoiceId: input.invoiceId,
          allowPreparedReceipt: input.allowPreparedReceipt,
        }),
        cache: "no-store",
      },
    );
  } catch {
    return {
      ok: false,
      status: 502,
      error: "Village payment API is unavailable",
    };
  }
  const body = (await response.json().catch(() => null)) as {
    ok?: boolean;
    code?: "not_found" | "unsupported" | "invalid";
    error?: string;
  } | null;

  if (response.ok && body?.ok) return { ok: true };
  return {
    ok: false,
    status: response.status,
    code: body?.code,
    error: body?.error ?? "Village could not record the payment",
  };
}
