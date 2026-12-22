import { z } from "zod";

import { requireInboxTenant } from "@/lib/inbox/api-handler";
import {
  JobCommunicationNotFoundError,
  loadJobCommunicationProjection,
  updateJobCommunicationOverrides,
} from "@/lib/provider/job-communication-data";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

const unresolvedPlaceholder = /\[[A-Za-z][A-Za-z ]*\]/;
const communicationOverrideSchema = z
  .union([
    z.boolean(),
    z.null(),
    z
      .object({
        enabled: z.boolean(),
        bodyOverride: z
          .string()
          .trim()
          .min(1)
          .max(1600)
          .refine((value) => !unresolvedPlaceholder.test(value), "Unresolved placeholder")
          .optional(),
      })
      .strict(),
  ]);

const overrideSchema = z
  .object({
    overrides: z
      .object({
        calendarInvites: communicationOverrideSchema.optional(),
        appointmentConfirmations24h: communicationOverrideSchema.optional(),
        appointmentReminders30m: communicationOverrideSchema.optional(),
        statusUpdates: communicationOverrideSchema.optional(),
        reviewRequests: communicationOverrideSchema.optional(),
      })
      .strict()
      .refine(
        (value) => Object.keys(value).length > 0,
        "At least one override is required",
      ),
  })
  .strict();

export async function GET(req: Request, context: RouteContext) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return Response.json({ error: "Invalid job id" }, { status: 400 });
  }

  try {
    const items = await loadJobCommunicationProjection(auth.tenantId, id);
    return Response.json({ items });
  } catch (error) {
    if (error instanceof JobCommunicationNotFoundError) {
      return Response.json({ error: "Job not found" }, { status: 404 });
    }
    throw error;
  }
}

export async function PATCH(req: Request, context: RouteContext) {
  const auth = requireInboxTenant(req);
  if ("error" in auth) return auth.error;

  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return Response.json({ error: "Invalid job id" }, { status: 400 });
  }
  const parsed = overrideSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid customer communication overrides" },
      { status: 400 },
    );
  }

  try {
    const items = await updateJobCommunicationOverrides(
      auth.tenantId,
      id,
      parsed.data.overrides,
    );
    return Response.json({ items });
  } catch (error) {
    if (error instanceof JobCommunicationNotFoundError) {
      return Response.json(
        { error: "Job or linked customer not found" },
        { status: 404 },
      );
    }
    throw error;
  }
}
