import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { executeRescheduleCalendarInvite } from "@/lib/calendar/reschedule-invite";
import { requireCtx } from "@/lib/context";
import { getProviderSnapshot } from "@/lib/provider/provider-data";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { normalizeRescheduleInput } from "@/lib/tools/provider/normalize-calendar-invite-input";

export const rescheduleCalendarInvite = createTool({
  name: "reschedule_calendar_invite",
  description:
    "Reschedule an existing visit to a new time the customer said, like Thursday at 2. " +
    "Use this for every move or reschedule, including jobs booked in the dashboard with no invite on this thread: " +
    "it finds the customer's upcoming booking and moves it. Never send a new invite to move a visit. " +
    "When the slot is open, the visit moves. When it conflicts or is outside hours, " +
    "the provider is notified privately. Providers may override a conflict.",
  parameters: z.object({
    when: z
      .string()
      .optional()
      .describe("Relative phrase the customer said, e.g. Thursday at 2"),
    startIso: z
      .string()
      .optional()
      .describe("New start datetime if already known (timezone-aware)"),
    durationMinutes: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("New duration in minutes (defaults to the original invite duration)"),
    title: z.string().optional().describe("Updated event title"),
    attendeeEmails: z
      .array(z.string().email())
      .optional()
      .describe("Attendee emails (defaults to the original invite recipients)"),
    location: z.string().optional(),
    description: z.string().optional(),
    forceApprove: z
      .boolean()
      .optional()
      .describe("Providers may override a conflict and send the update anyway"),
    bookingId: z
      .string()
      .optional()
      .describe(
        "Which visit to move, when an earlier result listed more than one (use the bookingId it gave)",
      ),
    customerName: z
      .string()
      .optional()
      .describe("Provider's 1:1 only: whose job to move when there is no invite on this thread"),
    confirmUnusual: z
      .boolean()
      .optional()
      .describe("true only after the owner confirmed the odd time or length an ASK FIRST result asked about"),
    acceptedConsent: z
      .boolean()
      .optional()
      .describe("true only after the customer agreed to move a time they picked themselves"),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const anchor = new Date();

    const snapshot = await getProviderSnapshot(ctx.tenantId);
    const timezone = await getProviderTimezone(ctx.tenantId, snapshot?.state ?? null);

    const raw = (input ?? {}) as Record<string, unknown>;
    const startIso = typeof raw.startIso === "string" ? raw.startIso.trim() : "";
    const when = typeof raw.when === "string" ? raw.when.trim() : "";
    // normalizeRescheduleInput accepts a parseable datetime on startIso. Do not
    // invent ISO from a relative phrase; pass `when` through as-is.
    const candidate = startIso || when;

    const normalized = normalizeRescheduleInput(
      { ...raw, startIso: candidate },
      anchor,
      timezone,
    );
    if (!normalized.ok) return normalized.message;

    const forceApprove = raw.forceApprove === true || raw.forceApprove === "true";
    const bookingId =
      typeof raw.bookingId === "string" && raw.bookingId.trim()
        ? raw.bookingId.trim()
        : undefined;
    const customerName =
      typeof raw.customerName === "string" && raw.customerName.trim()
        ? raw.customerName.trim()
        : undefined;

    return executeRescheduleCalendarInvite(ctx, normalized.value, {
      forceApprove,
      bookingId,
      customerName,
      confirmUnusual: raw.confirmUnusual === true,
      acceptedConsent: raw.acceptedConsent === true,
    });
  },
});
