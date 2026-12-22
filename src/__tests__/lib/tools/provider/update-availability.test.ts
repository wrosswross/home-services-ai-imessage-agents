import { beforeEach, describe, expect, it, vi } from "vitest";

const saveHoursNow = vi.hoisted(() => vi.fn());
const ctx = { tenantId: "tenant-A", mode: "provider_dm", role: "provider" };

vi.mock("@/lib/context", () => ({ requireCtx: () => ctx }));
vi.mock("@/lib/tools/provider/booking-page/run-page-change", () => ({ saveHoursNow }));

import { updateAvailability } from "@/lib/tools/provider/update-availability";

const run = (input: unknown) =>
  (updateAvailability as unknown as { handler: (i: unknown, o: unknown) => Promise<string> }).handler(
    input,
    {},
  );

beforeEach(() => {
  vi.clearAllMocks();
  saveHoursNow.mockResolvedValue("Saved hours:\n- Mon: 9am to 5pm to 9am to 5pm and 6pm to 8pm");
});

describe("update_availability", () => {
  it("adds to saved hours by default, so a new window never wipes the day", async () => {
    await run({ windows: [{ dayOfWeek: "Monday", startTime: "18:00", endTime: "20:00" }] });
    expect(saveHoursNow).toHaveBeenCalledWith(ctx, {
      mode: "add",
      windows: [{ dayOfWeek: 1, start: "18:00", end: "20:00" }],
      closedDays: [],
    });
  });

  it("replaces a day only when asked, and turns days off with closedDays", async () => {
    await run({
      mode: "replace",
      windows: [{ dayOfWeek: 1, startTime: "08:00", endTime: "16:00" }],
      closedDays: ["sat"],
    });
    expect(saveHoursNow).toHaveBeenCalledWith(ctx, {
      mode: "replace",
      windows: [{ dayOfWeek: 1, start: "08:00", end: "16:00" }],
      closedDays: [6],
    });
  });

  it("says closedDays is permanent and sends one-off dates to set_time_off", () => {
    const { description } = updateAvailability as unknown as { description: string };
    expect(description).toContain("closedDays removes a weekday from their week for good");
    expect(description).toContain("NEVER use this tool for one specific date or a date range");
    expect(description).toContain("set_time_off");
    expect(description).not.toContain("closedDays marks days they no longer work");
  });

  it("treats an unknown mode as add", async () => {
    await run({ mode: "wipe", windows: [{ dayOfWeek: 2, startTime: "08:00", endTime: "12:00" }] });
    expect(saveHoursNow.mock.calls[0]![1].mode).toBe("add");
  });

  it("asks when given nothing or a day it can't read", async () => {
    expect(await run({})).toContain("What days and hours");
    expect(await run({ windows: [{ dayOfWeek: "someday", startTime: "08:00", endTime: "12:00" }] })).toContain(
      "Couldn't parse day",
    );
    expect(saveHoursNow).not.toHaveBeenCalled();
  });
});
