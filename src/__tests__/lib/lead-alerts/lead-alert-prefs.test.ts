import { describe, expect, it, vi } from "vitest";

const mockFindUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { providerPreferences: { findUnique: mockFindUnique } },
}));

import {
  applyLeadAlertPrefsWrite,
  DEFAULT_LEAD_ALERT_PREFS,
  describeLeadAlertPrefsChange,
  LeadAlertPrefsPatchSchema,
  resolveLeadAlertPrefs,
} from "@/lib/lead-alerts/lead-alert-prefs";
import { loadLeadAlertPrefs } from "@/lib/lead-alerts/load-lead-alert-prefs";

describe("resolveLeadAlertPrefs", () => {
  it("defaults to the full card with everything on", () => {
    expect(resolveLeadAlertPrefs({})).toEqual({
      format: "full",
      source: true,
      contact: true,
      address: true,
      mapLink: true,
    });
    expect(resolveLeadAlertPrefs(null)).toEqual(DEFAULT_LEAD_ALERT_PREFS);
  });

  it("reads stored values and ignores junk", () => {
    expect(
      resolveLeadAlertPrefs({
        leadAlerts: { format: "one_line", mapLink: false, source: "nope", address: 0 },
      }),
    ).toEqual({ format: "one_line", source: true, contact: true, address: true, mapLink: false });
    expect(resolveLeadAlertPrefs({ leadAlerts: { format: "huge" } }).format).toBe("full");
  });
});

describe("applyLeadAlertPrefsWrite", () => {
  it("merges into channelPolicy without touching siblings", () => {
    const next = applyLeadAlertPrefsWrite(
      { sms: { needsYouNudges: true }, leadAlerts: { mapLink: false } },
      { format: "one_line" },
    );
    expect(next).toEqual({
      sms: { needsYouNudges: true },
      leadAlerts: { format: "one_line", source: true, contact: true, address: true, mapLink: false },
    });
  });
});

describe("LeadAlertPrefsPatchSchema", () => {
  it("rejects unknown keys so a typo cannot silently do nothing", () => {
    expect(LeadAlertPrefsPatchSchema.safeParse({ maps: false }).success).toBe(false);
    expect(LeadAlertPrefsPatchSchema.safeParse({ mapLink: false }).success).toBe(true);
  });
});

describe("describeLeadAlertPrefsChange", () => {
  it("describes format and toggle changes from and to", () => {
    const { lines, effects } = describeLeadAlertPrefsChange(DEFAULT_LEAD_ALERT_PREFS, {
      format: "one_line",
      mapLink: false,
      address: true,
    });
    expect(lines).toEqual([
      "Lead alert format: full card -> one line",
      "Lead alert: map link: on -> off",
    ]);
    expect(effects).toContain("New lead texts will leave out the map link.");
    expect(effects.join(" ")).not.toContain("—");
  });

  it("warns that one-line alerts skip source and map", () => {
    const { effects } = describeLeadAlertPrefsChange(
      { ...DEFAULT_LEAD_ALERT_PREFS, format: "one_line", mapLink: false },
      { mapLink: true },
    );
    expect(effects.at(-1)).toContain("One-line alerts stay short");
  });
});

describe("loadLeadAlertPrefs", () => {
  it("falls back to defaults when the read fails", async () => {
    mockFindUnique.mockRejectedValueOnce(new Error("db down"));
    expect(await loadLeadAlertPrefs("t1")).toEqual(DEFAULT_LEAD_ALERT_PREFS);
  });

  it("reads the tenant's stored prefs", async () => {
    mockFindUnique.mockResolvedValueOnce({ channelPolicy: { leadAlerts: { format: "one_line" } } });
    expect((await loadLeadAlertPrefs("t1")).format).toBe("one_line");
    expect(mockFindUnique).toHaveBeenLastCalledWith({
      where: { tenantId: "t1" },
      select: { channelPolicy: true },
    });
  });
});
