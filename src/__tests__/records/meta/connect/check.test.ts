import { describe, expect, it } from "vitest";

import { buildConnectCheck } from "@/records/lib/meta/connect/check";
import { META_CONNECT_SCOPES } from "@/records/lib/meta/connect/graph";

const allScopes = [...META_CONNECT_SCOPES];
const base = {
  pageTasks: ["ADVERTISE"],
  grantedScopes: allScopes,
  subscribed: true,
  leadsAccess: "granted" as const,
  adAccounts: [{ id: "act_1", name: "Ridgeline Ads" }],
};

describe("buildConnectCheck", () => {
  it("is all clear when nothing is missing (the check step is skipped)", () => {
    const check = buildConnectCheck(base);
    expect(check.allClear).toBe(true);
    expect(check.blocked).toBe(false);
  });

  it("blocks on missing leads access and names it", () => {
    const check = buildConnectCheck({ ...base, leadsAccess: "missing" });
    expect(check.blocked).toBe(true);
    expect(check.items.find((i) => i.key === "leads_access")).toMatchObject({
      ok: false,
      leadsAccess: "missing",
    });
  });

  it("a Page with no lead forms is never reported as having leads access", () => {
    const check = buildConnectCheck({ ...base, hasForms: false });
    expect(check.items.find((i) => i.key === "leads_access")).toMatchObject({
      ok: false,
      leadsAccess: "unknown",
      noForms: true,
    });
    expect(check.allClear).toBe(false);
    expect(check.blocked).toBe(true);
  });

  it("lists exactly the scopes not granted", () => {
    const check = buildConnectCheck({
      ...base,
      grantedScopes: allScopes.filter((s) => s !== "ads_read"),
    });
    expect(check.items.find((i) => i.key === "permissions")?.missingScopes).toEqual(["ads_read"]);
    expect(check.blocked).toBe(true);
  });

  it("blocks without the ADVERTISE task or the webhook subscription", () => {
    expect(buildConnectCheck({ ...base, pageTasks: ["MODERATE"] }).blocked).toBe(true);
    expect(buildConnectCheck({ ...base, subscribed: false }).blocked).toBe(true);
  });

  it("an unshared ad account is shown but never blocks", () => {
    const check = buildConnectCheck({ ...base, adAccounts: [] });
    expect(check.blocked).toBe(false);
    expect(check.allClear).toBe(false);
    expect(check.items.find((i) => i.key === "ad_account")).toMatchObject({
      ok: false,
      blocking: false,
    });
  });
});
