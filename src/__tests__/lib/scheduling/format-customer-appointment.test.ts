import { describe, expect, it } from "vitest";

import {
  formatCustomerAppointment,
  formatCustomerAppointmentInstant,
  isOffsetAwareIso,
} from "@/lib/scheduling/format-customer-appointment";

describe("formatCustomerAppointment", () => {
  it("prints the stored calendar face and tags the provider zone", () => {
    expect(
      formatCustomerAppointment("2026-08-31T13:00:00.000Z", {
        timezone: "America/New_York",
      }),
    ).toBe("Mon, Aug 31 at 1pm ET");
  });

  it("keeps the same 2:30pm face in every US zone and only changes the tag", () => {
    const slot = "2026-09-05T14:30:00.000Z";
    expect(
      formatCustomerAppointment(slot, { timezone: "America/New_York" }),
    ).toBe("Sat, Sep 5 at 2:30pm ET");
    expect(
      formatCustomerAppointment(slot, { timezone: "America/Chicago" }),
    ).toBe("Sat, Sep 5 at 2:30pm CT");
    expect(
      formatCustomerAppointment(slot, { timezone: "America/Denver" }),
    ).toBe("Sat, Sep 5 at 2:30pm MT");
    expect(
      formatCustomerAppointment(slot, { timezone: "America/Los_Angeles" }),
    ).toBe("Sat, Sep 5 at 2:30pm PT");
  });

  it("does not flip EST vs EDT on the same stored clock", () => {
    expect(
      formatCustomerAppointment("2026-01-12T14:00:00.000Z", {
        timezone: "America/New_York",
      }),
    ).toBe("Mon, Jan 12 at 2pm ET");
    expect(
      formatCustomerAppointment("2026-07-13T13:00:00.000Z", {
        timezone: "America/New_York",
      }),
    ).toBe("Mon, Jul 13 at 1pm ET");
  });

  it("lets Intl localize the date fields", () => {
    expect(
      formatCustomerAppointment("2026-08-31T13:00:00.000Z", {
        timezone: "Europe/London",
        locale: "en-GB",
      }),
    ).toMatch(/^Mon.*31 Aug at 1pm /);
  });

  it("falls back safely without returning raw ISO customer copy", () => {
    const raw = "2026-08-31T99:00:00.000Z";
    const formatted = formatCustomerAppointment(raw, {
      timezone: "America/New_York",
    });

    expect(formatted).toBe("the scheduled time");
    expect(formatted).not.toContain(raw);
    expect(formatted).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });

  it("uses the default provider timezone when the supplied zone is invalid", () => {
    expect(
      formatCustomerAppointment("2026-08-31T13:00:00.000Z", {
        timezone: "Not/A_Timezone",
      }),
    ).toBe("Mon, Aug 31 at 1pm ET");
  });
});

describe("formatCustomerAppointmentInstant", () => {
  it("prints 1pm ET for an offset-aware 1pm Eastern instant, not 5pm", () => {
    expect(
      formatCustomerAppointmentInstant("2026-09-16T13:00:00-04:00", {
        timezone: "America/New_York",
      }),
    ).toBe("Wed, Sep 16 at 1pm ET");
  });

  it("prints the same 1pm ET for the equivalent UTC instant", () => {
    expect(
      formatCustomerAppointmentInstant("2026-09-16T17:00:00.000Z", {
        timezone: "America/New_York",
      }),
    ).toBe("Wed, Sep 16 at 1pm ET");
  });

  it("prints 10am PT for that same instant in America/Los_Angeles", () => {
    expect(
      formatCustomerAppointmentInstant("2026-09-16T13:00:00-04:00", {
        timezone: "America/Los_Angeles",
      }),
    ).toBe("Wed, Sep 16 at 10am PT");
  });
});

describe("isOffsetAwareIso", () => {
  it("is true for Z and ±hh:mm suffixes", () => {
    expect(isOffsetAwareIso("2026-09-16T17:00:00.000Z")).toBe(true);
    expect(isOffsetAwareIso("2026-09-16T13:00:00Z")).toBe(true);
    expect(isOffsetAwareIso("2026-09-16T13:00:00-04:00")).toBe(true);
    expect(isOffsetAwareIso("2026-09-16T13:00:00+00:00")).toBe(true);
  });

  it("is false for naive datetimes and date-only strings", () => {
    expect(isOffsetAwareIso("2026-09-16T13:00:00")).toBe(false);
    expect(isOffsetAwareIso("2026-09-16")).toBe(false);
    expect(isOffsetAwareIso("")).toBe(false);
  });
});
