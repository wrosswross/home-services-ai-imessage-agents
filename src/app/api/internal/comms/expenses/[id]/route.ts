import type { NextRequest } from "next/server";
import { z } from "zod";

import { deleteExpenseForTenant, patchExpenseForTenant } from "@/records/lib/internal-comms/expenses";
import {
  authorizeInternalRequest,
  contractError,
  readJsonBody,
  runIdempotent,
  toResponse,
} from "@/records/lib/internal-comms/route";

export const runtime = "nodejs";

const badId = () => toResponse(contractError("invalid", "id must be a UUID", 400));

/** Correct an expense the owner logged (amount, name, date, job, category). */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return badId();
  const body = await readJsonBody(request);
  return runIdempotent(request, { tenant: auth.tenant, scope: "expenses.update", required: true }, () =>
    patchExpenseForTenant(auth.tenant, id, body),
  );
}

/** Delete an expense logged by mistake. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authorizeInternalRequest(request);
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return badId();
  return runIdempotent(request, { tenant: auth.tenant, scope: "expenses.delete", required: true }, () =>
    deleteExpenseForTenant(auth.tenant, id),
  );
}
