import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { notifyAvailabilityInquiry } from "@/lib/inbox/notify-availability-inquiry";
import * as providerData from "@/lib/provider/provider-data";
import {
  findOpenSlotsOnDay,
  formatDayLabel,
  hasWorkingHoursOnDay,
} from "@/lib/scheduling/find-open-slots";
import { loadCollectedFacts } from "@/lib/calendar/calendar-facts";
import { findDayOverrideApproval } from "@/lib/calendar/scheduling-approval";
import { formatCustomerAppointmentInstant } from "@/lib/scheduling/format-customer-appointment";
import {
  formatAmbiguousOptions,
  resolveRelativeDate,
  resolveWeekDays,
} from "@/lib/scheduling/resolve-relative-date";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { wallClockDayWindow } from "@/lib/scheduling/wall-clock";
import type { NotifyAvailabilityInquiryResult } from "@/lib/inbox/notify-availability-inquiry";
import type { Ctx } from "@/lib/resolver";
import { resolveCustomerThreadProvider } from "@/lib/tools/homeowner/provider-link";
import { shouldNotifyGroupAvailability } from "@/lib/scheduling/concrete-ask";

function buildNotifyLine(notifyResult: NotifyAvailabilityInquiryResult): string {
  if (notifyResult.ok === false) {
    return "Could not add this to the provider inbox right now.";
  }
  if (notifyResult.smsSent) {
    return "Provider notified in Inbox and by text about this availability request.";
  }
  if (notifyResult.taskCreated) {
    return "Provider has a Needs You task in Inbox (text ping unavailable).";
  }
  return "Provider already has this availability request in Inbox.";
}

/**
 * What to tell the agent when a day has no bookable slot. Without this, the day
 * branch said "ask the customer for another preference", so a provider who works
 * Fridays but never saved Friday hours got asked to pick a different day over
 * and over.
 */
export function buildClosedDayGuidance(opts: {
  providerPresent: boolean;
  outsideHours: boolean;
  dayLabel: string;
  approvedTimeLabel: string | null;
}): string {
  if (opts.approvedTimeLabel) {
    return (
      `The provider already approved ${opts.approvedTimeLabel} on ${opts.dayLabel}, ` +
      `so treat that slot as bookable. Book it with send_calendar_invite and confirm it ` +
      `to the customer in one line. Do NOT ask the provider to confirm this time again ` +
      `and do NOT ask the customer to pick another day.`
    );
  }

  const why = opts.outsideHours
    ? `${opts.dayLabel} is outside the saved working hours on file, not necessarily a busy day.`
    : `${opts.dayLabel} is already full on the calendar.`;

  if (!opts.providerPresent) {
    return `${why} Offer the next nearby day or ask the customer for another preference.`;
  }

  return (
    `${why} The provider is in this thread and can override it. If they already named ` +
    `a time for this day, book it with send_calendar_invite instead of asking again. ` +
    `Otherwise ask them one short question: work ${opts.dayLabel} anyway, or offer another day. ` +
    `Do NOT tell the customer the day is unavailable before the provider has answered, and ` +
    `do NOT claim a calendar error.`
  );
}

function anchorDateIso(anchor: Date, timezone: string): string {
  // en-CA renders dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(anchor);
}

function isCustomerGroup(mode: string): boolean {
  return mode === "customer_group";
}

function providerIsInThread(ctx: Ctx): boolean {
  return ctx.participants.some((participant) => participant.role === "provider");
}

function skipGroupNotify(ctx: Ctx, targetDate: string, inquiryNote?: string): boolean {
  if (!isCustomerGroup(ctx.mode)) return false;
  // Provider is in the room: this check is read-only and texts nobody.
  if (providerIsInThread(ctx)) return true;
  return !shouldNotifyGroupAvailability({ targetDate, inquiryNote });
}

export const checkSchedulingAvailability = createTool({
  name: "check_scheduling_availability",
  description:
    "Check open appointment times for the linked provider on a specific day or week. " +
    "Use on linked threads when a customer asks about availability or wants to book. " +
    "On a one-to-one homeowner thread it always notifies the provider in Inbox and by text. " +
    "In a group where the provider is present this is read-only and texts nobody. " +
    "If the provider is not in the group, a concrete day or time also notifies Inbox; a vague week scan stays read-only. " +
    "Returns concrete open slots you can offer (e.g. Saturday at 11am and 1:30pm). " +
    "A day with no slots reports whether it is outside saved working hours or actually full, and a day " +
    "the provider already overrode comes back bookable. Saved hours are not a hard no when the provider is present. " +
    "Only works when this conversation is linked to one provider.",
  parameters: z.object({
    targetDate: z
      .string()
      .describe(
        "Calendar day as YYYY-MM-DD, a relative phrase like 'next saturday', or a week phrase like 'next week'",
      ),
    inquiryNote: z
      .string()
      .optional()
      .describe(
        "Brief summary of what the homeowner asked (scope, pricing question, surfaces, etc.)",
      ),
    durationMinutes: z
      .number()
      .int()
      .positive()
      .default(60)
      .describe("Visit duration in minutes (default 60)"),
    maxSlots: z
      .number()
      .int()
      .min(1)
      .max(5)
      .default(3)
      .describe("Maximum number of slot options to return"),
  }),
  handler: async ({ targetDate, inquiryNote, durationMinutes, maxSlots }, _opts): Promise<string> => {
    const ctx = requireCtx();
    const linkedProviderProfileId = await resolveCustomerThreadProvider(ctx);

    if (!linkedProviderProfileId) {
      return (
        "This conversation is not linked to a specific provider, so I cannot read their calendar. " +
        "Offer to find a local pro or ask which provider they mean."
      );
    }

    const tenantId = linkedProviderProfileId;
    const anchor = new Date();
    const snapshot = await providerData.getProviderSnapshot(tenantId);
    const timezone = await getProviderTimezone(tenantId, snapshot?.state ?? null);

    const isoDateMatch = /^\d{4}-\d{2}-\d{2}$/.test(targetDate.trim());

    // Week phrases ("next week") scan the whole week so we can offer real days
    // instead of bouncing the homeowner with a clarifying question.
    const weekRange = isoDateMatch
      ? { ok: false as const }
      : resolveWeekDays(targetDate, anchor, timezone);
    if (weekRange.ok && weekRange.days.length > 0) {
      const days = weekRange.days;
      const [availability, bookings] = await Promise.all([
        providerData.getRecurringAvailability(tenantId),
        providerData.getBookingsInRange(
          tenantId,
          wallClockRangeStart(days[0]!),
          wallClockRangeEnd(days[days.length - 1]!),
        ),
      ]);

      const openDays: Array<{ label: string; slots: ReturnType<typeof findOpenSlotsOnDay> }> = [];
      for (const day of days) {
        const daySlots = findOpenSlotsOnDay(day, availability, bookings, timezone, durationMinutes, 2);
        if (daySlots.length === 0) continue;
        openDays.push({ label: formatDayLabel(day, timezone), slots: daySlots });
        if (openDays.length >= 3) break;
      }

      const phraseLabel = targetDate.trim().toLowerCase();
      const readOnlyGroup = skipGroupNotify(ctx, targetDate, inquiryNote);
      const notifyLine = readOnlyGroup
        ? null
        : buildNotifyLine(
            await notifyAvailabilityInquiry({
              providerProfileId: linkedProviderProfileId,
              dateLabel: phraseLabel,
              dateIso: days[0]!,
              inquiryNote,
              slotsSummary:
                openDays.length > 0
                  ? openDays
                      .map((d) => `${d.label}: ${d.slots.map((s) => s.label).join(", ")}`)
                      .join("; ")
                  : "none on calendar",
            }),
          );

      if (openDays.length === 0) {
        return [
          `No open ${durationMinutes}-minute slots ${phraseLabel}.`,
          ...(notifyLine ? [notifyLine] : []),
          "Offer a nearby week or ask the customer for another preference.",
        ].join(" ");
      }

      const dayLines = openDays.map(
        (d) =>
          `- ${d.label}: ${d.slots.map((s) => `${s.label} (startIso: ${s.startIso})`).join(", ")}`,
      );
      return [
        `Open ${phraseLabel} (${durationMinutes} min visits):`,
        ...dayLines,
        "",
        ...(notifyLine ? [notifyLine] : []),
        readOnlyGroup
          ? "Offer two or three of these day/time options in the group. This check is read-only and does not text anyone. When the provider picks or overrides a time here, book it in that same turn with send_calendar_invite or reschedule_calendar_invite."
          : "Offer two or three of these day/time options. Tell the homeowner the provider has been notified. If they pick one, call hold_calendar_slot with that startIso.",
      ].join("\n");
    }

    const resolved = isoDateMatch
      ? { ok: true as const, dateIso: targetDate.trim() }
      : resolveRelativeDate(targetDate, anchor, timezone);
    if (!resolved.ok) {
      const readOnlyGroup = skipGroupNotify(ctx, targetDate, inquiryNote);
      // On homeowner_dm, notify the provider even when the date is unclear so
      // the lead is never lost while we clarify. Vague group week scans stay silent.
      const notifyLine = readOnlyGroup
        ? null
        : buildNotifyLine(
            await notifyAvailabilityInquiry({
              providerProfileId: linkedProviderProfileId,
              dateLabel: targetDate.trim() || "an unspecified day",
              dateIso: anchorDateIso(anchor, timezone),
              inquiryNote,
            }),
          );

      if (resolved.ambiguous.length >= 2) {
        const question = formatAmbiguousOptions(
          anchor,
          timezone,
          resolved.ambiguous[0]!,
          resolved.ambiguous[1]!,
        );
        return notifyLine ? `${question}\n${notifyLine}` : question;
      }
      return [
        "Could not resolve that date. Ask the customer which exact day works (e.g. Monday or Tuesday).",
        ...(notifyLine ? [notifyLine] : []),
        readOnlyGroup
          ? "Do NOT claim a calendar error. Ask which day they prefer."
          : "Do NOT claim a calendar error. Say the provider has been notified and ask which day they prefer.",
      ].join("\n");
    }

    const dateIso = resolved.dateIso;
    const [availability, bookings] = await Promise.all([
      providerData.getRecurringAvailability(tenantId),
      providerData.getBookingsInRange(
        tenantId,
        wallClockRangeStart(dateIso),
        wallClockRangeEnd(dateIso),
      ),
    ]);

    const slots = findOpenSlotsOnDay(
      dateIso,
      availability,
      bookings,
      timezone,
      durationMinutes,
      maxSlots,
    );

    const dayLabel = formatDayLabel(dateIso, timezone);

    const slotsSummary =
      slots.length > 0 ? slots.map((s) => s.label).join(", ") : "none on calendar";

    const readOnlyGroup = skipGroupNotify(ctx, targetDate, inquiryNote);
    const providerNotifyLine = readOnlyGroup
      ? null
      : buildNotifyLine(
          await notifyAvailabilityInquiry({
            providerProfileId: linkedProviderProfileId,
            dateLabel: dayLabel,
            dateIso,
            inquiryNote,
            slotsSummary,
          }),
        );

    if (slots.length === 0) {
      // A day the provider already overrode is bookable, whatever the hours say.
      const approved = findDayOverrideApproval(
        await loadCollectedFacts(ctx.conversationId),
        { dateIso, timezone, anyCustomer: true },
      );

      return [
        `No open ${durationMinutes}-minute slots on ${dayLabel} from saved availability.`,
        ...(providerNotifyLine ? [providerNotifyLine] : []),
        buildClosedDayGuidance({
          providerPresent: providerIsInThread(ctx),
          outsideHours: !hasWorkingHoursOnDay(dateIso, availability, timezone),
          dayLabel,
          approvedTimeLabel: approved
            ? formatCustomerAppointmentInstant(approved.startIso, { timezone })
            : null,
        }),
      ].join(" ");
    }

    const slotLines = slots.map((s) => `- ${s.label} (startIso: ${s.startIso})`).join("\n");
    return [
      `Open on ${dayLabel} (${durationMinutes} min visits):`,
      slotLines,
      "",
      ...(providerNotifyLine ? [providerNotifyLine] : []),
      readOnlyGroup
        ? "Offer these times in the group. This check is read-only and does not text anyone. When the provider picks or overrides a time here, book it in that same turn: send_calendar_invite for a new visit, reschedule_calendar_invite to move an existing one. Do not hand the booking back to them as a task."
        : "Offer these times in your reply. Tell the homeowner the provider has been notified. If they pick one, call hold_calendar_slot with that startIso.",
    ].join("\n");
  },
});

// Stored booking slots are wall-clock digits (wall-clock.ts), so a calendar
// day is its 00:00Z to the next 00:00Z. Half a day of margin each side picks
// up a late job from the night before (or an early one after) whose buffer
// can still reach into this day.
const RANGE_MARGIN_MS = 12 * 60 * 60 * 1000;

function wallClockRangeStart(dateIso: string): Date {
  return new Date(wallClockDayWindow(dateIso).dayStart.getTime() - RANGE_MARGIN_MS);
}

function wallClockRangeEnd(dateIso: string): Date {
  return new Date(wallClockDayWindow(dateIso).dayEnd.getTime() + RANGE_MARGIN_MS);
}
