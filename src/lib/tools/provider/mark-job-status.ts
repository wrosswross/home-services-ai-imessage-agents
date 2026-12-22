import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { logger } from "@/lib/logger";
import { inngest } from "@/lib/inngest";
import { bookingIdentifiersForCustomer } from "@/lib/provider/customer-booking-identifiers";
import * as providerData from "@/lib/provider/provider-data";
import * as publicWrite from "@/lib/provider/public-write";
import {
  formatToolFailed,
  formatToolOk,
} from "@/lib/tools/shared/format-tool-result";

const STATUS_MAP: Record<string, string> = {
  on_my_way: "on the way",
  job_start: "in progress",
  job_complete: "completed",
  job_cancel: "cancelled",
};

export type JobStatusTransition =
  | "on_my_way"
  | "job_start"
  | "job_complete"
  | "job_cancel";

export type JobStatusSideEffectsEvent = {
  tenantId: string;
  bookingId: string;
  transition: JobStatusTransition;
  conversationId: string;
  customerPhone: string | null;
  customerFirstName: string | null;
};

function formatAmbiguousCrewJobs(
  options: providerData.CrewDispatchOption[],
): string {
  const lines = options.map((o, i) => {
    const when = o.scheduledAt.toISOString();
    const book = o.bookingId ?? "no booking link";
    return `${i + 1}. ${o.clientFirstName} @ ${when} (bookingId=${book})`;
  });
  return (
    "Multiple active jobs are assigned to you - say which one, or pass bookingId:\n" +
    lines.join("\n")
  );
}

/** Best-effort crew_dispatches mirror after a booking (or dispatch-only) transition. */
async function syncDispatchAfterTransition(
  tenantId: string,
  transition: "on_my_way" | "job_start" | "job_complete",
  opts: {
    bookingId?: string | null;
    dispatchId?: string | null;
    crewMemberId?: string | null;
  },
): Promise<void> {
  try {
    await publicWrite.syncCrewDispatchStatus(tenantId, transition, opts);
  } catch (err) {
    logger.warn("mark_job_status.dispatch_sync_failed", {
      err: String(err),
      tenantId,
      bookingId: opts.bookingId ?? null,
      dispatchId: opts.dispatchId ?? null,
      transition,
    });
  }
}

function enqueueJobStatusSideEffects(data: JobStatusSideEffectsEvent): void {
  inngest
    .send({
      name: "comms/job.status-side-effects",
      data,
    })
    .catch((err) => {
      logger.warn("mark_job_status.side_effects_enqueue_failed", {
        err: String(err),
        bookingId: data.bookingId,
        transition: data.transition,
      });
    });
}

export const markJobStatus = createTool({
  name: "mark_job_status",
  description:
    "Update the status of a booking. " +
    "You MUST use one of these four exact values for transition - no other strings are accepted: " +
    "on_my_way (heading to the job — customer ETA only, does not start work), " +
    "job_start (work begins → in_progress), " +
    "job_complete (job is done → completed), " +
    "job_cancel (cancel the booking - confirm first, irreversible). " +
    "If bookingId is omitted, uses the nearest upcoming accepted/in_progress booking " +
    "(crew role: only jobs assigned to that crew member via crew_dispatches). " +
    "When the provider names a customer, pass customerName so the named customer's " +
    "next booking is used instead of the tenant-wide nearest job.",
  parameters: z.object({
    transition: z.enum(["on_my_way", "job_start", "job_complete", "job_cancel"]),
    bookingId: z
      .string()
      .uuid()
      .optional()
      .describe(
        "Optional booking UUID. Omit to auto-select the nearest active booking.",
      ),
    customerName: z
      .string()
      .optional()
      .describe(
        "Customer name when the provider said whose job (e.g. Karen). " +
          "Resolves that customer's next active booking.",
      ),
  }),
  handler: async ({ transition, bookingId, customerName }, _opts): Promise<string> => {
    const ctx = requireCtx();

    // Runtime guard: since runAgentLoop bypasses Zod validation, reject any value
    // that isn't one of the three accepted enum members before hitting the DB.
    const VALID = new Set(["on_my_way", "job_start", "job_complete", "job_cancel"]);
    if (!VALID.has(transition as string)) {
      return `Invalid transition "${String(transition)}". Use on_my_way, job_start, job_complete, or job_cancel.`;
    }

    // Resolve booking ID if not supplied.
    let resolvedId = bookingId ?? null;
    let customerFirstName: string | null = null;
    let crewMemberId: string | null = null;
    let dispatchOnlyId: string | null = null;

    if (!resolvedId) {
      if (ctx.role === "crew") {
        // Crew must not use the tenant-wide next booking - only their dispatches.
        const next = await providerData.getCrewNextActiveBooking(
          ctx.tenantId,
          ctx.actorId,
        );
        if (next.status === "not_found") {
          return "No active job assigned to you.";
        }
        if (next.status === "ambiguous") {
          return formatAmbiguousCrewJobs(next.options);
        }
        crewMemberId = next.crewMemberId;
        customerFirstName = next.customerFirstName;
        if (next.status === "dispatch_only") {
          dispatchOnlyId = next.dispatchId;
        } else {
          resolvedId = next.bookingId;
        }
      } else if (customerName?.trim()) {
        const hits = await providerData.lookupCustomer(ctx.tenantId, {
          name: customerName.trim(),
        });
        if (hits.length === 0) {
          return `No customer matching "${customerName.trim()}". Pass bookingId or a fuller name.`;
        }
        if (hits.length > 1) {
          const names = hits
            .map((h) => [h.firstName, h.lastName].filter(Boolean).join(" "))
            .join(", ");
          return `Multiple customers match "${customerName.trim()}" (${names}). Pass bookingId.`;
        }
        // Match on every identifier the customer has, not just a Village
        // account: residential customers rarely have one, and Village's own
        // agent-created bookings carry a CRM id, name, and phone instead.
        const next = await providerData.getNextActiveBookingForCustomer(
          ctx.tenantId,
          bookingIdentifiersForCustomer(hits[0]!),
        );
        if (!next) return `No active booking found for ${customerName.trim()}.`;
        resolvedId = next.id;
        customerFirstName = next.customerFirstName;
      } else {
        const next = await providerData.getNextActiveBooking(ctx.tenantId);
        if (!next) return "No active booking found.";
        resolvedId = next.id;
        customerFirstName = next.customerFirstName;
      }
    } else if (ctx.role === "crew") {
      // Explicit bookingId still scopes dispatch sync to this crew member.
      crewMemberId = await providerData.resolvePublicCrewMemberId(
        ctx.tenantId,
        ctx.actorId,
      );
    }

    // Dispatch-only path: open crew_dispatch with no booking_id.
    if (dispatchOnlyId && !resolvedId) {
      if (transition === "job_cancel") {
        return (
          "This assignment has no linked booking, so it cannot be cancelled here. " +
          "Tell your provider."
        );
      }
      if (
        transition !== "on_my_way" &&
        transition !== "job_start" &&
        transition !== "job_complete"
      ) {
        return `Invalid transition "${String(transition)}". Use on_my_way, job_start, job_complete, or job_cancel.`;
      }
      try {
        await publicWrite.syncCrewDispatchStatus(ctx.tenantId, transition, {
          dispatchId: dispatchOnlyId,
          crewMemberId,
        });
      } catch (err) {
        logger.error("mark_job_status.dispatch_only_write_failed", {
          err: String(err),
          tenantId: ctx.tenantId,
          dispatchId: dispatchOnlyId,
          transition,
        });
        return formatToolFailed(
          "could not update the job status. The change did not save. Tell them it was not updated and do NOT claim it succeeded.",
        );
      }
      const label = STATUS_MAP[transition] ?? transition;
      const customerLabel = customerFirstName
        ? ` for ${customerFirstName}`
        : "";
      return formatToolOk(`Assignment${customerLabel} marked ${label}.`);
    }

    if (!resolvedId) {
      return "No active booking found.";
    }

    let result: Awaited<ReturnType<typeof publicWrite.transitionBookingStatus>>;
    try {
      result = await publicWrite.transitionBookingStatus(
        ctx.tenantId,
        resolvedId,
        transition,
      );
    } catch (err) {
      logger.error("mark_job_status.write_failed", {
        err: String(err),
        tenantId: ctx.tenantId,
        bookingId: resolvedId,
        transition,
      });
      return formatToolFailed(
        "could not update the booking status. The change did not save. Tell the provider it was not updated and do NOT claim it succeeded.",
      );
    }

    customerFirstName = customerFirstName ?? result.customerFirstName;
    const label = STATUS_MAP[transition] ?? result.newStatus;
    const customerLabel = customerFirstName ? ` for ${customerFirstName}` : "";

    // Mirror onto crew_dispatches (crew-scoped when role=crew).
    if (
      transition === "on_my_way" ||
      transition === "job_start" ||
      transition === "job_complete"
    ) {
      await syncDispatchAfterTransition(ctx.tenantId, transition, {
        bookingId: resolvedId,
        crewMemberId: ctx.role === "crew" ? crewMemberId : null,
      });
    }

    // Ack first. Customer SMS, calendar, completion email, and PDF run
    // after this return via comms/job.status-side-effects.
    enqueueJobStatusSideEffects({
      tenantId: ctx.tenantId,
      bookingId: resolvedId,
      transition,
      conversationId: ctx.conversationId,
      customerPhone: result.customerPhone,
      customerFirstName,
    });

    return formatToolOk(`Booking${customerLabel} marked ${label}.`);
  },
});
