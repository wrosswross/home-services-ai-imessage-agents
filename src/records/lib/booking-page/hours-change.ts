import { z } from "zod";
import { Prisma } from "@/records/db/client";
import { prisma } from "@/records/lib/prisma";
import { normalizeRanges } from "@/records/lib/availability/utils";
import { dayName, rangeLabel } from "./format";
import { changeError, type BuiltChange, type ChangeError } from "./result";

// Weekly hours, saved the same way the app's hours editor saves them
// (PUT /api/availability/weekly): every recurring row goes, the new week goes
// in. Per-date rows are left alone.
//
// Two input shapes:
// - an array: the whole week (Claude's update_hours). Days left out are off.
// - { mode, windows, closedDays } (Vinny over text): "add" keeps what is saved
//   and adds the new windows; "replace" swaps out only the days named. Days
//   in closedDays become days off.

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export const weeklySlotSchema = z.object({
  dayOfWeek: z.number().int().min(0).max(6).describe("0 = Sunday ... 6 = Saturday."),
  start: z.string().regex(TIME).describe('24-hour local time, e.g. "09:00".'),
  end: z.string().regex(TIME).describe('24-hour local time, e.g. "17:30".'),
});

export type WeeklySlot = z.infer<typeof weeklySlotSchema>;

export const weeklyHoursSchema = z.array(weeklySlotSchema).min(1).max(28);

const dayEditSchema = z
  .object({
    mode: z.enum(["add", "replace"]),
    windows: z.array(weeklySlotSchema).max(28).default([]),
    closedDays: z.array(z.number().int().min(0).max(6)).max(7).default([]),
  })
  .refine((v) => v.windows.length + v.closedDays.length > 0, {
    message: "Give at least one day.",
  });

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const timeOfDay = (t: string) => new Date(`1970-01-01T${t}:00.000Z`);
const hhmm = (d: Date) => d.toISOString().slice(11, 16);

/** Error text for bad hours, or null. Ranges on one day may touch but not overlap. */
export function weeklyHoursError(slots: WeeklySlot[]): string | null {
  const byDay = new Map<number, WeeklySlot[]>();
  for (const slot of slots) {
    if (minutes(slot.start) >= minutes(slot.end)) {
      return `${dayName(slot.dayOfWeek)}: start time must be before end time.`;
    }
    byDay.set(slot.dayOfWeek, [...(byDay.get(slot.dayOfWeek) ?? []), slot]);
  }
  for (const [day, list] of byDay) {
    const sorted = [...list].sort((a, b) => minutes(a.start) - minutes(b.start));
    for (let i = 1; i < sorted.length; i += 1) {
      if (minutes(sorted[i]!.start) < minutes(sorted[i - 1]!.end)) {
        return `${dayName(day)}: ${rangeLabel(sorted[i - 1]!.start, sorted[i - 1]!.end)} and ${rangeLabel(sorted[i]!.start, sorted[i]!.end)} overlap.`;
      }
    }
  }
  return null;
}

function dayLines(slots: WeeklySlot[]): Map<number, string> {
  const byDay = new Map<number, WeeklySlot[]>();
  for (const s of slots) byDay.set(s.dayOfWeek, [...(byDay.get(s.dayOfWeek) ?? []), s]);
  const out = new Map<number, string>();
  for (const [day, list] of byDay) {
    out.set(
      day,
      [...list]
        .sort((a, b) => minutes(a.start) - minutes(b.start))
        .map((s) => rangeLabel(s.start, s.end))
        .join(" and "),
    );
  }
  return out;
}

/**
 * The schedule the owner sees in the app today. With no weekly rows, the
 * app's editor shows one built from per-date rows (GET /api/availability/weekly),
 * so the preview starts from that too.
 */
async function currentWeek(providerProfileId: string): Promise<WeeklySlot[]> {
  const recurring = await prisma.availability.findMany({
    where: { providerProfileId, date: null, isActive: true },
    select: { dayOfWeek: true, startTime: true, endTime: true },
  });
  if (recurring.length > 0) {
    return recurring.map((r) => ({
      dayOfWeek: r.dayOfWeek,
      start: hhmm(r.startTime),
      end: hhmm(r.endTime),
    }));
  }
  const perDate = await prisma.availability.findMany({
    where: { providerProfileId, date: { not: null }, isActive: true },
    select: { date: true, startTime: true, endTime: true },
  });
  const byDay = new Map<number, { startTime: string; endTime: string }[]>();
  for (const row of perDate) {
    if (!row.date) continue;
    const day = row.date.getUTCDay();
    byDay.set(day, [
      ...(byDay.get(day) ?? []),
      { startTime: hhmm(row.startTime), endTime: hhmm(row.endTime) },
    ]);
  }
  return [...byDay.entries()].flatMap(([dayOfWeek, ranges]) =>
    normalizeRanges(ranges).map((r) => ({ dayOfWeek, start: r.startTime, end: r.endTime })),
  );
}

function isUniqueViolation(err: unknown): boolean {
  return (
    (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") ||
    (typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002")
  );
}

/** Thrown from write() so the caller can answer with a clear message. */
export class HoursConflictError extends Error {
  readonly status = 409;
  constructor() {
    super(
      "One of those start times matches a one-off date already on the calendar, so Village can't save it as weekly hours. Move that start time by a few minutes, or change the one-off date in the app's hours screen.",
    );
  }
}

export async function buildHoursChange(
  providerProfileId: string,
  rawInput: unknown,
): Promise<BuiltChange | ChangeError> {
  const plan = await planWeek(rawInput, providerProfileId);
  if (!plan.ok) return plan.error;
  const { next } = plan;

  const bad = weeklyHoursError(next);
  if (bad) {
    return changeError(
      plan.mode === "add"
        ? `${bad} To change a day's hours instead of adding to them, replace that day.`
        : bad,
    );
  }

  const was = dayLines(plan.current);
  const now = dayLines(next);
  const lines: string[] = [];
  for (let day = 0; day < 7; day += 1) {
    const from = was.get(day) ?? "off";
    const to = now.get(day) ?? "off";
    if (from !== to) lines.push(`${dayName(day)}: ${from} to ${to}`);
  }

  return {
    ok: true,
    lines: lines.length > 0 ? lines : ["Your hours already match this."],
    noChange: lines.length === 0,
    write: async () => {
      try {
        await prisma.$transaction(async (tx) => {
          await tx.availability.deleteMany({ where: { providerProfileId, date: null } });
          if (next.length > 0) {
            await tx.availability.createMany({
              data: next.map((slot) => ({
                providerProfileId,
                dayOfWeek: slot.dayOfWeek,
                date: null,
                startTime: timeOfDay(slot.start),
                endTime: timeOfDay(slot.end),
                isActive: true,
                bufferMinutes: 15,
              })),
            });
          }
        });
      } catch (err) {
        // The (provider, day_of_week, start_time) unique index also covers
        // per-date rows, so a weekly window can collide with a one-off date.
        if (isUniqueViolation(err)) throw new HoursConflictError();
        throw err;
      }
    },
  };
}

type WeekPlan =
  | { ok: true; mode: "week" | "add" | "replace"; current: WeeklySlot[]; next: WeeklySlot[] }
  | { ok: false; error: ChangeError };

async function planWeek(rawInput: unknown, providerProfileId: string): Promise<WeekPlan> {
  if (Array.isArray(rawInput)) {
    const parsed = weeklyHoursSchema.safeParse(rawInput);
    if (!parsed.success) {
      return {
        ok: false,
        error: changeError(
          "Give at least one day with a start and end time, like Monday 09:00 to 17:00.",
        ),
      };
    }
    const current = await currentWeek(providerProfileId);
    return { ok: true, mode: "week", current, next: parsed.data };
  }

  const parsed = dayEditSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: changeError(
        "Give the days and times, like Monday 09:00 to 17:00, or the days they no longer work.",
      ),
    };
  }
  const { mode, windows, closedDays } = parsed.data;
  if (windows.some((w) => closedDays.includes(w.dayOfWeek))) {
    return { ok: false, error: changeError("A day can't be both off and given hours.") };
  }
  const current = await currentWeek(providerProfileId);
  const touched = new Set([
    ...closedDays,
    ...(mode === "replace" ? windows.map((w) => w.dayOfWeek) : []),
  ]);
  const kept = current.filter((s) => !touched.has(s.dayOfWeek));
  // An exact repeat of a saved window is not a new window.
  const added = windows.filter(
    (w) => !kept.some((k) => k.dayOfWeek === w.dayOfWeek && k.start === w.start && k.end === w.end),
  );
  return { ok: true, mode, current, next: [...kept, ...added] };
}
